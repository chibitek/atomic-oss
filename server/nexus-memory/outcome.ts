// The compact session outcome Atomic writes to Nexus after every settled bot
// turn. Deterministic and free: built from what was asked, the bot's own final
// message and the turn's digest. No model call.

import { nexusClientFromTools } from "./client-link.ts";

export interface OutcomeInput {
  botName: string;
  prompt: string;
  reply: string;
  ok: boolean;
  stopReason?: string;
  tools: string[];
  /** Bounded previews from this turn, not model-written claims of tool use. */
  toolResults?: OutcomeToolResult[];
  files: string[];
  /** Room or task name, when there is one. */
  where?: string;
}

export interface OutcomeToolResult { name: string; ok?: boolean; input?: string; output?: string }

export interface OutcomeLink {
  url: string;
  kind: "pull_request" | "mochii_task" | "mochii_project" | "link";
  source?: "request" | "bot reply" | "tool result";
}

export interface SessionOutcome {
  title: string;
  content: string;
  what: string;
  result: string;
  next_steps: string;
  decisions: string[];
  links: OutcomeLink[];
  tags: string[];
  /** The Nexus client link for memory_write: set only when the turn's
   * successful Nexus calls named exactly one client (client-link.ts). */
  clientLink: { kyc_customer_id: string } | Record<string, never>;
}

const MAX_PROMPT = 600;
const MAX_RESULT = 700;
const MAX_CONTENT = 4_000;
const MAX_LIST = 6;
const MAX_LINKS = 10;

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

function firstLine(text: string): string {
  return text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? "";
}

/** The person's words without Atomic's attachment tags. */
export function promptText(text: string): string {
  return text
    .replace(/<attached-(?:image|file)\b[^>]*\/>/g, "")
    .replace(/<pointed-screen\b[^>]*>[\s\S]*?<\/pointed-screen>/g, "")
    .replace(/<pasted-text\b[^>]*>[\s\S]*?<\/pasted-text>/g, "")
    .trim();
}

function stripMarkdown(line: string): string {
  return line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").replace(/^#+\s*/, "").replace(/\*\*/g, "").trim();
}

const DECISION_RE = /^(?:decision|decided|we decided|i decided|we(?:'ll| will) go with|going with|chose|we chose|agreed)\b/i;
const NEXT_HEADING_RE = /^(?:#+\s*)?(?:\*\*)?(?:next steps?|next|to ?dos?|follow[- ]?ups?|what(?:'s| is) next|remaining)\s*:?\s*(?:\*\*)?\s*:?\s*$/i;
const NEXT_INLINE_RE = /^(?:next(?: step)?s?|todo|follow[- ]?up)\s*:\s*(.+)$/i;

export function extractDecisions(reply: string): string[] {
  const out: string[] = [];
  for (const raw of reply.split(/\r?\n/)) {
    const line = stripMarkdown(raw);
    if (line && DECISION_RE.test(line)) out.push(clip(line, 240));
    if (out.length >= MAX_LIST) break;
  }
  return out;
}

export function extractNextSteps(reply: string): string[] {
  const lines = reply.split(/\r?\n/);
  const out: string[] = [];
  for (let i = 0; i < lines.length && out.length < MAX_LIST; i += 1) {
    const raw = lines[i]!.trim();
    const inline = NEXT_INLINE_RE.exec(stripMarkdown(raw));
    if (inline) {
      out.push(clip(inline[1]!, 240));
      continue;
    }
    if (!NEXT_HEADING_RE.test(raw)) continue;
    for (let j = i + 1; j < lines.length && out.length < MAX_LIST; j += 1) {
      const item = lines[j]!.trim();
      if (!item) {
        if (out.length) break;
        continue;
      }
      if (/^#+\s/.test(item) || NEXT_HEADING_RE.test(item)) break;
      if (!/^(?:[-*+]|\d+[.)])\s+/.test(item)) break;
      out.push(clip(stripMarkdown(item), 240));
    }
  }
  return [...new Set(out)];
}

const URL_RE = /\bhttps?:\/\/[^\s<>()"'`\]]+/g;

/** Capability URLs are credentials, not durable references. Omit the whole URL. */
function credentialUrl(url: URL): boolean {
  if (url.username || url.password) return true;
  const parameters = [url.search.slice(1), url.hash.slice(1).replace(/\?/g, "&")];
  return parameters.some((part) => [...new URLSearchParams(part.replace(/;/g, "&")).keys()].some((raw) => {
    let name = raw;
    // URLSearchParams decodes once; reject nested encodings too.
    for (let i = 0; i < 3 && name.includes("%"); i += 1) {
      try { name = decodeURIComponent(name); } catch { return true; }
    }
    name = name.toLowerCase().replace(/[^a-z0-9]/g, "");
    return /token|secret|signature|credential|password|authorization/.test(name)
      || /^(?:sig|key|apikey|auth|code|jwt|policy|keypairid|awsaccesskeyid|xamz.*|xgoog.*)$/.test(name);
  }));
}

function omitCredentialUrls(text: string): string {
  return text.replace(URL_RE, (raw) => {
    try { return credentialUrl(new URL(raw)) ? "[credential URL omitted]" : raw; }
    catch { return raw; }
  });
}

export function extractLinks(...texts: string[]): OutcomeLink[] {
  const seen = new Set<string>();
  const out: OutcomeLink[] = [];
  for (const text of texts) {
    // The outcome is a compact reference index, never an unbounded log copy.
    for (const match of text.slice(0, 64_000).matchAll(URL_RE)) {
      const url = match[0].replace(/[.,;:!?]+$/, "");
      if (url.length > 600 || seen.has(url)) continue;
      let parsed: URL;
      try { parsed = new URL(url); } catch { continue; }
      if (credentialUrl(parsed)) continue;
      seen.add(url);
      const mochii = parsed.hostname === "mochii.example.invalid";
      const kind: OutcomeLink["kind"] = parsed.hostname === "github.com" && /^\/[^/]+\/[^/]+\/pull\/\d+\/?$/.test(parsed.pathname)
        ? "pull_request"
        : mochii && (parsed.searchParams.has("taskId") || parsed.searchParams.has("task") || /^\/tasks(?:\/|$)/.test(parsed.pathname))
          ? "mochii_task"
          : mochii && /^\/projects\/[^/]+\/?$/.test(parsed.pathname) ? "mochii_project" : "link";
      out.push({ url, kind });
    }
  }
  return rankLinks(out);
}

function rankLinks(links: OutcomeLink[]): OutcomeLink[] {
  const rank = { pull_request: 0, mochii_task: 1, mochii_project: 2, link: 3 } as const;
  return [...new Map(links.map((link) => [link.url, link])).values()]
    .sort((a, b) => rank[a.kind] - rank[b.kind]).slice(0, MAX_LINKS);
}

function firstSentences(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  // A sentence ends at . ! or ? followed by a space or the end, so the dots
  // inside a URL or a version number never split one.
  const sentences = flat.match(/.+?[.!?](?=\s|$)\s*|.+$/g) ?? [flat];
  let out = "";
  for (const sentence of sentences) {
    if ((out + sentence).length > max) break;
    out += sentence;
    if (out.length > max / 2) break;
  }
  return clip(out || flat, max);
}

export function buildSessionOutcome(input: OutcomeInput): SessionOutcome {
  const prompt = omitCredentialUrls(input.prompt);
  const asked = clip(promptText(prompt), MAX_PROMPT) || "(no text; the turn continued earlier work)";
  const reply = omitCredentialUrls(input.reply).trim();
  const tools = [...new Set(input.tools)].slice(0, 8);
  const files = [...new Set(input.files)].slice(0, 8);
  const decisions = extractDecisions(reply);
  const nextSteps = extractNextSteps(reply);
  const links = rankLinks([
    ...extractLinks(prompt).map((link) => ({ ...link, source: "request" as const })),
    ...extractLinks(reply).map((link) => ({ ...link, source: "bot reply" as const })),
    ...(input.toolResults ?? []).slice(0, 40).filter((tool) => tool.ok === true)
      .flatMap((tool) => extractLinks(tool.output ?? "").map((link) => ({ ...link, source: "tool result" as const }))),
  ]);
  const reported = input.ok
    ? (reply ? firstSentences(reply, MAX_RESULT) : "No text reply.")
    : `Turn did not finish${input.stopReason ? ` (${clip(input.stopReason, 120)})` : ""}.${reply ? ` ${firstSentences(reply, MAX_RESULT - 60)}` : ""}`;

  const resultParts = [input.ok ? `Bot reported: ${reported}` : reported];
  if (tools.length) resultParts.push(`Tools: ${tools.join(", ")}.`);
  if (files.length) resultParts.push(`Files: ${files.join(", ")}.`);
  const result = resultParts.join(" ");

  const lines = [
    `Asked: ${asked}`,
    `Turn: ${input.ok ? "settled" : "not finished"}. Project completion and output verification are not established by this receipt.`,
    `Report: ${result}`,
    ...(decisions.length ? ["Decisions:", ...decisions.map((d) => `- ${d}`)] : []),
    ...(nextSteps.length ? ["Next steps:", ...nextSteps.map((s) => `- ${s}`)] : []),
  ];
  const references: string[] = [];
  for (const link of links) {
    const line = `- [${link.kind}; ${link.source}] ${link.url}`;
    if (references.join("\n").length + line.length > 2_000) continue;
    references.push(line);
  }
  const referenceText = references.length ? `\nReferences (not verification):\n${references.join("\n")}` : "";
  const body = lines.join("\n");
  const budget = MAX_CONTENT - referenceText.length;
  const content = (body.length > budget ? `${body.slice(0, budget - 1)}…` : body) + referenceText;

  const clientId = nexusClientFromTools((input.toolResults ?? []).filter((tool) => tool.ok !== false));
  const title = clip(`${input.botName}: ${firstLine(promptText(prompt)) || (input.where ?? "conversation")}`, 120);
  return {
    title,
    content,
    what: `Asked: ${asked}`,
    result,
    next_steps: nextSteps.join("\n"),
    decisions,
    links,
    tags: ["atomic", "session-outcome", input.ok ? "turn-settled" : "not-finished", ...(links.some((l) => l.kind === "pull_request") ? ["pull-request"] : [])],
    clientLink: clientId ? { kyc_customer_id: clientId } : {},
  };
}
