// Human-in-the-loop (HITL) routine template bundle.
//
// Four scheduled routine templates where a bot checks something on a schedule
// and hands the person a short ranked list of options. Nothing a run proposes
// is published, deployed or sent until the person approves it:
//
//  - every prompt carries HITL_GATE_MARKER and spells out the approval gate;
//  - a routine run whose snapshotted prompt carries the marker is gated by
//    the server (server/hitl-routine-gate.ts): an outbound send, publish or
//    production deploy asked for during that run is never auto-approved,
//    whatever the bot's approval level, GOD MODE or a delegated grant says.
//    The approval card stays for the person.
//
// Deterministic code only (LOCK 2026-10-07): templates, ranking, badge caps
// and option parsing are plain functions with tests. No runtime model call.
import { badgeText } from "./badge-count.ts";

/** First line of every HITL template prompt. The server recognises a gated
 * routine run by this marker in the run's prompt snapshot. */
export const HITL_GATE_MARKER = "[HITL approval gate]";

/** ADHD-friendly: a person is offered at most three picks. */
export const HITL_MAX_OPTIONS = 3;

export type HitlTemplateId =
  | "daily-source-scan"
  | "noon-improvement-options"
  | "daily-seo-aeo-suggestions"
  | "newsletter-presend-review";

export type HitlOutboundKind = "send" | "publish" | "deploy";

export interface HitlRoutineTemplate {
  id: HitlTemplateId;
  name: string;
  /** One short line for the picker. */
  summary: string;
  /** Local wall-clock time, HH:MM. */
  time: string;
  /** Local weekdays, Sunday = 0. */
  weekdays: number[];
  /** What the run proposes, used in the ranked list heading. */
  optionNoun: string;
  /** Outbound actions this routine must never take without approval. */
  gatedActions: readonly HitlOutboundKind[];
  prompt: string;
}

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

const GATE_RULES = [
  HITL_GATE_MARKER,
  "Approval gate: do not publish, deploy, merge, post, or send any email, newsletter or other outbound message during this run. Prepare drafts and proposals only.",
  "End with a ranked list of at most 3 options, numbered 1 to 3, best first, one line each, then ask which option to approve. Wait for my explicit approval in this conversation before acting on any option. If I do not answer, do nothing.",
  "Keep it short: no preamble, no counts above 10 (write 10+ instead).",
].join("\n");

function promptFor(task: string): string {
  return `${GATE_RULES}\n\nTask: ${task}`;
}

export const HITL_ROUTINE_TEMPLATES: readonly HitlRoutineTemplate[] = [
  {
    id: "daily-source-scan",
    name: "Daily source scan",
    summary: "Scans your sources each morning and lists what is new. Nothing is published.",
    time: "09:00",
    weekdays: ALL_DAYS,
    optionNoun: "findings",
    gatedActions: ["publish", "deploy", "send"],
    prompt: promptFor("Scan the sources and properties I configured for this bot (sites, feeds, repos, docs). List what is new or changed since the last run, skip anything already reported, and rank the top findings by importance. For each, give the source link and one suggested next step. Do not change, publish or post anything."),
  },
  {
    id: "noon-improvement-options",
    name: "Noon improvement options",
    summary: "At noon, proposes 3 ranked improvements. You pick one to approve.",
    time: "12:00",
    weekdays: ALL_DAYS,
    optionNoun: "improvement options",
    gatedActions: ["publish", "deploy", "send"],
    prompt: promptFor("Review the site, product or project I configured for this bot and propose exactly 3 concrete improvement options, ranked by impact for the effort. For each, give what to change, why, and the effort (S, M or L). When I approve one, prepare that change as a draft or pull request for my review. Never merge, deploy or publish it yourself."),
  },
  {
    id: "daily-seo-aeo-suggestions",
    name: "Daily SEO and AEO suggestions",
    summary: "Daily SEO and answer-engine suggestions, ranked for your approval.",
    time: "14:00",
    weekdays: ALL_DAYS,
    optionNoun: "SEO and AEO suggestions",
    gatedActions: ["publish", "deploy", "send"],
    prompt: promptFor("Check the site I configured for this bot for SEO (search engines) and AEO (answer engines and chatbots citing the site). Give up to 3 specific suggestions, ranked by expected impact, each naming the page, the change and why it helps. Base every suggestion on what you actually found and link the page. Do not edit the live site."),
  },
  {
    id: "newsletter-presend-review",
    name: "Newsletter pre-send review",
    summary: "Reviews the newsletter draft before it goes out. Nothing sends without your approval.",
    time: "07:30",
    weekdays: [1, 2, 3, 4, 5],
    optionNoun: "review decisions",
    gatedActions: ["send", "publish"],
    prompt: promptFor("Find the newsletter draft scheduled to go out and review it: recipients, subject line, links, facts, spelling, and anything that should not go out. Then offer up to 3 ranked decisions, for example 1. Approve and send as is, 2. Approve after these fixes (list them), 3. Hold this issue. Never send, schedule or test-send the newsletter yourself. Sending happens only after I approve, through the normal send approval."),
  },
];

export function hitlRoutineTemplate(id: string): HitlRoutineTemplate | undefined {
  return HITL_ROUTINE_TEMPLATES.find((template) => template.id === id);
}

/** True when a routine prompt (or a run's prompt snapshot) is gated. */
export function isHitlGatedPrompt(prompt: string | undefined | null): boolean {
  return typeof prompt === "string" && prompt.trimStart().startsWith(HITL_GATE_MARKER);
}

/** Editor seed for a template: name, instructions and a daily schedule at the
 * template's time. The caller creates it paused so the person reviews it. */
export function hitlTemplateSeed(template: HitlRoutineTemplate, day: number, atLocalTime: (day: number, time: string) => number): {
  kind: "routine";
  name: string;
  description: string;
  at: number;
  durationMinutes: number;
  botIds: string[];
  schedule: { type: "daily"; time: string; weekdays: number[] };
  startPaused: true;
} {
  return {
    kind: "routine",
    name: template.name,
    description: template.prompt,
    at: atLocalTime(day, template.time),
    durationMinutes: 30,
    botIds: [],
    schedule: { type: "daily", time: template.time, weekdays: [...template.weekdays] },
    startPaused: true,
  };
}

// ── Outbound action detection ────────────────────────────────────────────

const SEND_TOOL = /(?:^|__|[-_.])(?:send|reply|forward)(?:[-_]?(?:email|mail|message|newsletter|broadcast|campaign|sms|dm|draft))?(?:[-_]|$)/i;
const SEND_COMMAND = /\b(?:resend|sendgrid|mailgun|postmark)\b[^\n;&|]*\b(?:send|emails?|broadcasts?)\b|\b(?:emails?|broadcasts?)\s+send\b|\bcurl\b[^\n]*\bapi\.resend\.com\/emails\b|\bgh\s+(?:issue|pr)\s+comment\b|\b(?:slack|discord)\b[^\n;&|]*\bpost\b/i;
const PUBLISH_TOOL = /(?:^|__|[-_.])(?:publish|post_to|tweet|create_post|schedule_post|broadcast)(?:[-_]|$)/i;
const PUBLISH_COMMAND = /\b(?:npm|pnpm|yarn)\s+publish\b|\bgh\s+release\s+create\b|\bgit\s+push\b|\bwp\s+post\s+(?:create|update)\b[^\n]*--post_status=publish/i;
const DEPLOY_COMMAND = new RegExp([
  String.raw`\bvercel\b[^\n;&|]*(?:--prod\b|\bpromote\b|\bdeploy\b)`,
  String.raw`\brailway\s+(?:up|redeploy|deploy)\b`,
  String.raw`\bfly(?:ctl)?\s+deploy\b`,
  String.raw`\bnetlify\s+deploy\b`,
  String.raw`\bsupabase\s+(?:db\s+push|functions\s+deploy)\b`,
  String.raw`\bwrangler\s+(?:deploy|publish)\b`,
  String.raw`\bgh\s+pr\s+merge\b`,
  String.raw`\bpnpm\s+release(?::[a-z]+)?\b`,
].join("|"), "i");
const DEPLOY_TOOL = /(?:^|__)(?:deploy|redeploy|merge|promote)(?:[-_]|$)/i;

/** Which outbound kind a permission request is, or null when it is not an
 * outbound send, publish or deploy. Read-only look-ups such as "list sent
 * emails" are not matched by tool name alone unless the name says send. */
export function hitlOutboundKind(tool: string, summary: string | undefined): HitlOutboundKind | null {
  const name = tool ?? "";
  const text = summary ?? "";
  if (DEPLOY_TOOL.test(name) || DEPLOY_COMMAND.test(text)) return "deploy";
  if (PUBLISH_TOOL.test(name) || PUBLISH_COMMAND.test(text)) return "publish";
  if (SEND_TOOL.test(name.replace(/^mcp__/, "")) || SEND_COMMAND.test(text)) return "send";
  return null;
}

// ── Ranked options, ADHD-friendly ────────────────────────────────────────

export interface HitlOption {
  rank: number;
  text: string;
}

const OPTION_LINE = /^\s*(?:\*{0,2})(\d{1,2})[.):]\*{0,2}\s+(?:\*{0,2})(.+?)\s*$/;

/** Reads the numbered options from a run's report, in the order written,
 * and keeps at most HITL_MAX_OPTIONS. */
export function parseHitlOptions(report: string | undefined | null, max: number = HITL_MAX_OPTIONS): HitlOption[] {
  if (!report) return [];
  const seen = new Set<number>();
  const options: HitlOption[] = [];
  for (const line of report.split(/\r?\n/)) {
    const match = OPTION_LINE.exec(line);
    if (!match) continue;
    const rank = Number(match[1]);
    if (rank < 1 || seen.has(rank)) continue;
    seen.add(rank);
    options.push({ rank, text: match[2].replace(/\*\*$/, "").trim() });
  }
  return options.sort((a, b) => a.rank - b.rank).slice(0, Math.max(0, Math.min(max, HITL_MAX_OPTIONS)))
    .map((option, index) => ({ rank: index + 1, text: option.text }));
}

/** "3 improvement options ready for you", with any count above 10 as "10+". */
export function hitlOptionsHeadline(count: number, noun = "options"): string {
  if (count <= 0) return "Nothing needs you";
  return `${badgeText(count)} ${count === 1 ? noun.replace(/s$/, "") : noun} ready for you`;
}

/** Badge text for how many HITL results wait on the person: never above "10+". */
export function hitlBadge(waiting: number): string {
  return badgeText(waiting);
}
