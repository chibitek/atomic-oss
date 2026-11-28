// The "New bot" interview: a few friendly questions, one at a time, and
// Atomic creates the bot itself (name, standing instructions, icon, engine,
// tools and routines). Nobody writes a persona or opens Settings.
//
// Everything here is pure, so the questions' defaults, the checks on what a
// person typed and the instructions written from the answers are unit tested
// without a server (shared/bot-interview.test.ts). The dialog lives in
// src/components/BotInterview.tsx; creation in src/lib/bot-interview.ts.
import { CHIEF_OF_STAFF_NAME } from "./chief-of-staff.ts";

export const BOT_INTERVIEW_STEPS = ["purpose", "name", "focus", "tools", "routines", "tone", "summary"] as const;
export type BotInterviewStep = (typeof BOT_INTERVIEW_STEPS)[number];

export const BOT_INTERVIEW_PURPOSES = ["assistant", "inbox", "calendar", "clients", "writing", "research", "other"] as const;
export type BotInterviewPurpose = (typeof BOT_INTERVIEW_PURPOSES)[number];

export const BOT_INTERVIEW_TONES = ["friendly", "direct", "formal"] as const;
export type BotInterviewTone = (typeof BOT_INTERVIEW_TONES)[number];

/** "team": an ordinary company bot. "personal": the Private Bot, which keeps
 * its own rules (personal subscriptions and connections only). */
export type BotInterviewMode = "team" | "personal";

export interface BotInterviewRoutineChoice {
  on: boolean;
  /** HH:MM, 24-hour, in this computer's time zone. */
  time: string;
}

export interface BotInterviewAnswers {
  purpose: BotInterviewPurpose;
  /** Optional words in the person's own language: "keep on top of Acme's renewals". */
  purposeDetail: string;
  name: string;
  /** Which accounts, clients or projects it covers. Free text, optional. */
  focus: string;
  /** Tool ids from the interview context ("mcp:mochii", "account:<id>"). */
  tools: string[];
  routines: {
    morning: BotInterviewRoutineChoice;
    wrapUp: BotInterviewRoutineChoice;
    weekly: BotInterviewRoutineChoice & { day: number };
  };
  tone: BotInterviewTone;
}

/** One tool the interview can offer, as GET /api/bot-interview/context
 * describes it. Only tools that exist on this computer are listed. */
export interface BotInterviewTool {
  id: string;
  kind: "mcp" | "account";
  /** What the tool is ("mochii", "nexus", another MCP server's name), or
   * the account's provider. The id carries the configured server's name. */
  name: string;
  /** The account's address, for an account. */
  detail?: string;
  /** ready: works now. signIn: set up, needs the person's sign-in once.
   * unavailable: cannot serve this person yet (reason says why). */
  status: "ready" | "signIn" | "unavailable";
  reason?: string;
}

export interface BotInterviewContext {
  /** IANA zone of this computer; routines run in it. */
  timeZone: string;
  /** Names already taken (lower-cased compare). */
  takenNames: string[];
  tools: BotInterviewTool[];
  /** Whether Google / Microsoft sign-in is set up in this build. */
  accountProviders: Array<"google" | "microsoft">;
}

/** What Chibi already learned before it opened the interview, so the first
 * questions start from the person's own words. Every field is optional. */
export interface BotInterviewPrefill {
  purpose?: BotInterviewPurpose;
  purposeDetail?: string;
  name?: string;
  focus?: string;
}

/** The card Chibi posts in chat (a message's `botInterview`). */
export interface BotInterviewCardData {
  mode: BotInterviewMode;
  prefill: BotInterviewPrefill;
  status: "open" | "created" | "dismissed";
  createdBotId?: string;
  createdBotName?: string;
}

export const NAME_MAX = 60;
export const DETAIL_MAX = 300;
export const FOCUS_MAX = 600;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isPurpose(value: unknown): value is BotInterviewPurpose {
  return typeof value === "string" && (BOT_INTERVIEW_PURPOSES as readonly string[]).includes(value);
}
export function isTone(value: unknown): value is BotInterviewTone {
  return typeof value === "string" && (BOT_INTERVIEW_TONES as readonly string[]).includes(value);
}
export function isStep(value: unknown): value is BotInterviewStep {
  return typeof value === "string" && (BOT_INTERVIEW_STEPS as readonly string[]).includes(value);
}

/** Name ideas for each purpose. The first is the default. */
export const NAME_SUGGESTIONS: Record<BotInterviewPurpose, readonly string[]> = {
  assistant: ["Max", "Sidekick", "Ace"],
  inbox: ["Inbox Helper", "Ivy", "Postie"],
  calendar: ["Planner", "Cal", "Tempo"],
  clients: ["Client Desk", "Morgan", "Account Pal"],
  writing: ["Writer", "Quill", "Drafts"],
  research: ["Researcher", "Scout", "Sage"],
  other: ["Helper", "Robin", "Buddy"],
};

/** One icon colour per purpose. Teal is Chibi's and never used here. */
export const PURPOSE_COLORS: Record<BotInterviewPurpose, "coral" | "blue" | "purple" | "orange" | "pink" | "green" | "cyan"> = {
  assistant: "coral",
  inbox: "blue",
  calendar: "purple",
  clients: "orange",
  writing: "pink",
  research: "green",
  other: "cyan",
};

/** The job title written under the bot's name. */
export const PURPOSE_TITLES: Record<BotInterviewPurpose, string> = {
  assistant: "Work assistant",
  inbox: "Inbox assistant",
  calendar: "Calendar assistant",
  clients: "Client and project assistant",
  writing: "Writing assistant",
  research: "Research assistant",
  other: "Assistant",
};

const PURPOSE_DUTIES: Record<BotInterviewPurpose, string[]> = {
  assistant: [
    "Help with everyday work: email, calendar, tasks, notes and quick questions.",
    "Keep track of what needs the person's attention and remind them before things slip.",
  ],
  inbox: [
    "Keep the person's inbox under control: sort what matters, summarise long threads and draft replies.",
    "Flag anything urgent, anything waiting on the person, and anything that needs a decision.",
  ],
  calendar: [
    "Look after the person's calendar: what is coming up, conflicts, and time to prepare for each meeting.",
    "Prepare short meeting notes with who is attending and what to cover.",
  ],
  clients: [
    "Keep the person on top of their clients and projects: open tasks, deadlines and anything at risk.",
    "Prepare short status updates and the next steps for each client or project.",
  ],
  writing: [
    "Draft, rewrite and polish emails, documents and posts in the person's voice.",
    "Keep writing clear and short; offer two options when the tone is unclear.",
  ],
  research: [
    "Research questions the person asks and come back with a short, sourced answer.",
    "Say plainly how sure you are and where the information came from.",
  ],
  other: [
    "Help with whatever the person asks, as described below.",
  ],
};

const TONE_RULES: Record<BotInterviewTone, string> = {
  friendly: "Be warm and friendly, and keep it short.",
  direct: "Be brief and direct: lead with the answer, skip the small talk.",
  formal: "Be professional and polite, as you would write to a client.",
};

const TOOL_DESCRIPTIONS: Record<string, string> = {
  mochii: "Mochii: the person's tasks and projects. Read what is due and what is at risk; ask before creating, changing or closing anything.",
  nexus: "Nexus: the company's shared memory and notes. Use it to recall context about clients and past conversations.",
  google: "Google account: Gmail, Google Calendar and Drive.",
  microsoft: "Microsoft account: Outlook mail and calendar.",
};

export const WEEKDAY_ONLY = [1, 2, 3, 4, 5] as const;

/** Safe answers for every question: an interview skipped from start to finish
 * still produces a sensible, working bot. `tools` defaults to every tool that
 * works right now. */
export function defaultAnswers(context?: Pick<BotInterviewContext, "tools">, prefill: BotInterviewPrefill = {}): BotInterviewAnswers {
  const purpose = prefill.purpose ?? "assistant";
  return {
    purpose,
    purposeDetail: cleanText(prefill.purposeDetail, DETAIL_MAX),
    name: cleanName(prefill.name) || NAME_SUGGESTIONS[purpose][0],
    focus: cleanText(prefill.focus, FOCUS_MAX),
    tools: (context?.tools ?? []).filter((tool) => tool.status === "ready").map((tool) => tool.id),
    routines: {
      morning: { on: true, time: "08:00" },
      wrapUp: { on: false, time: "17:00" },
      weekly: { on: true, time: "15:00", day: 5 },
    },
    tone: "friendly",
  };
}

function cleanText(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

/** A name as it would be saved: one line, trimmed. */
export function cleanName(value: unknown): string {
  return typeof value === "string" ? value.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim().slice(0, NAME_MAX) : "";
}

export type NameProblem = "empty" | "tooLong" | "reserved" | "taken";

/** Why a name cannot be used, or undefined. Chibi's name is always reserved:
 * Chibi stays the one Chief of Staff and is never renamed or copied. */
export function nameProblem(raw: string, takenNames: readonly string[] = []): NameProblem | undefined {
  if (/[\r\n]/.test(raw)) return "tooLong";
  const name = raw.trim();
  if (!name) return "empty";
  if (name.length > NAME_MAX) return "tooLong";
  if (name.toLowerCase() === CHIEF_OF_STAFF_NAME.toLowerCase()) return "reserved";
  if (takenNames.some((taken) => taken.trim().toLowerCase() === name.toLowerCase())) return "taken";
  return undefined;
}

/** A free name close to the one wanted: "Max", then "Max 2", "Max 3"… */
export function freeName(wanted: string, takenNames: readonly string[]): string {
  const base = cleanName(wanted) || NAME_SUGGESTIONS.assistant[0];
  if (!nameProblem(base, takenNames)) return base;
  for (let n = 2; n < 100; n += 1) {
    const candidate = `${base.slice(0, NAME_MAX - 4)} ${n}`;
    if (!nameProblem(candidate, takenNames)) return candidate;
  }
  return `${base.slice(0, NAME_MAX - 7)} ${Date.now() % 100_000}`;
}

/** Suggestions for the name question, without taken ones. */
export function nameSuggestions(purpose: BotInterviewPurpose, takenNames: readonly string[] = []): string[] {
  return NAME_SUGGESTIONS[purpose].filter((name) => !nameProblem(name, takenNames));
}

export function validTime(value: unknown): value is string {
  return typeof value === "string" && CLOCK.test(value);
}

/** Turn whatever a time box holds ("8", "8:5", "0800", "8:00 pm") into
 * HH:MM, or undefined when it is not a time. */
export function normalizeTime(raw: string): string | undefined {
  const text = raw.trim().toLowerCase().replace(/\s+/g, "");
  const match = /^(\d{1,2})(?::?(\d{2}))?(am|pm|a|p)?$/.exec(text) ?? /^(\d{1,2}):(\d{1})(am|pm|a|p)?$/.exec(text);
  if (!match) return undefined;
  let hours = Number(match[1]);
  const minutes = match[2] === undefined ? 0 : Number(match[2]);
  const meridiem = match[3];
  if (meridiem) {
    if (hours < 1 || hours > 12) return undefined;
    if (meridiem.startsWith("p") && hours !== 12) hours += 12;
    if (meridiem.startsWith("a") && hours === 12) hours = 0;
  }
  if (hours > 23 || minutes > 59) return undefined;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

/** Every answer checked, with safe values put back where one is broken (a
 * resumed draft from an older build, a hand-edited value). Never throws. */
export function sanitizeAnswers(raw: unknown, context?: Pick<BotInterviewContext, "tools">): BotInterviewAnswers {
  const fallback = defaultAnswers(context);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fallback;
  const value = raw as Record<string, unknown>;
  const purpose = isPurpose(value.purpose) ? value.purpose : fallback.purpose;
  const routines = value.routines && typeof value.routines === "object" ? value.routines as Record<string, unknown> : {};
  const choice = (key: "morning" | "wrapUp" | "weekly"): BotInterviewRoutineChoice => {
    const item = routines[key] && typeof routines[key] === "object" ? routines[key] as Record<string, unknown> : {};
    return {
      on: typeof item.on === "boolean" ? item.on : fallback.routines[key].on,
      time: validTime(item.time) ? item.time : fallback.routines[key].time,
    };
  };
  const weeklyRaw = routines.weekly && typeof routines.weekly === "object" ? routines.weekly as Record<string, unknown> : {};
  const day = typeof weeklyRaw.day === "number" && Number.isInteger(weeklyRaw.day) && weeklyRaw.day >= 0 && weeklyRaw.day <= 6
    ? weeklyRaw.day : fallback.routines.weekly.day;
  const known = context ? new Set(context.tools.filter((tool) => tool.status !== "unavailable").map((tool) => tool.id)) : null;
  const tools = Array.isArray(value.tools)
    ? [...new Set(value.tools.filter((id): id is string => typeof id === "string" && id.length <= 200 && (!known || known.has(id))))]
    : fallback.tools;
  return {
    purpose,
    purposeDetail: cleanText(value.purposeDetail, DETAIL_MAX),
    name: cleanName(value.name) || NAME_SUGGESTIONS[purpose][0],
    focus: cleanText(value.focus, FOCUS_MAX),
    tools,
    routines: { morning: choice("morning"), wrapUp: choice("wrapUp"), weekly: { ...choice("weekly"), day } },
    tone: isTone(value.tone) ? value.tone : fallback.tone,
  };
}

// ── a saved, unfinished interview ────────────────────────────────────────

export interface BotInterviewDraft {
  version: 1;
  mode: BotInterviewMode;
  step: BotInterviewStep;
  answers: BotInterviewAnswers;
  /** The Chibi card this interview came from, if any. */
  card?: { botId: string; threadId: string; messageId: string };
  savedAt: number;
}

export const DRAFT_MAX_AGE_MS = 14 * 24 * 60 * 60_000;

export function draftKey(mode: BotInterviewMode): string {
  return `atomic.botInterview.v1.${mode}`;
}

/** A saved draft, or undefined when there is none worth resuming (missing,
 * broken, another mode, or older than two weeks). */
export function parseDraft(raw: string | null | undefined, mode: BotInterviewMode, now = Date.now()): BotInterviewDraft | undefined {
  if (!raw) return undefined;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return undefined; }
  if (!value || typeof value !== "object") return undefined;
  const draft = value as Record<string, unknown>;
  if (draft.version !== 1 || draft.mode !== mode || typeof draft.savedAt !== "number") return undefined;
  if (now - draft.savedAt > DRAFT_MAX_AGE_MS) return undefined;
  const card = draft.card && typeof draft.card === "object" ? draft.card as Record<string, unknown> : undefined;
  return {
    version: 1,
    mode,
    step: isStep(draft.step) ? draft.step : "purpose",
    answers: sanitizeAnswers(draft.answers),
    ...(card && typeof card.botId === "string" && typeof card.threadId === "string" && typeof card.messageId === "string"
      ? { card: { botId: card.botId, threadId: card.threadId, messageId: card.messageId } } : {}),
    savedAt: draft.savedAt,
  };
}

// ── what Atomic writes from the answers ──────────────────────────────────

export interface PersonaOptions {
  mode: BotInterviewMode;
  /** The person's first name, when Atomic knows it. */
  ownerName?: string;
  timeZone: string;
  /** The tools offered, to describe the chosen ones. */
  tools: readonly BotInterviewTool[];
}

/** "Kevin" from "Kevin Smith"; undefined when Atomic does not know a name. */
export function firstName(full: string | undefined): string | undefined {
  const first = full?.trim().split(/\s+/)[0];
  return first && first.length <= 40 ? first : undefined;
}

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function toolLine(tool: BotInterviewTool): string {
  if (tool.kind === "account") {
    const base = TOOL_DESCRIPTIONS[tool.name] ?? `${tool.name} account.`;
    return tool.detail ? `${base.replace(/\.$/, "")} (${tool.detail}).` : base;
  }
  return TOOL_DESCRIPTIONS[tool.name] ?? `${tool.name}: a connected tool. Use it when it helps with the request.`;
}

/** The bot's standing instructions (SOUL.md), written from the answers in
 * plain words. English, like every other built-in instruction; the bot is
 * told to answer in the person's language. */
export function personaFromAnswers(answers: BotInterviewAnswers, options: PersonaOptions): string {
  const name = cleanName(answers.name) || NAME_SUGGESTIONS[answers.purpose][0];
  const who = options.ownerName?.trim() ? options.ownerName.trim() : "the person";
  const whose = options.ownerName?.trim() ? `${options.ownerName.trim()}'s` : "the person's";
  const chosen = options.tools.filter((tool) => answers.tools.includes(tool.id) && tool.status !== "unavailable");
  const lines: string[] = [
    `# ${name}`,
    "",
    `You are ${name}, ${whose} ${PURPOSE_TITLES[answers.purpose].toLowerCase()} in Atomic.${options.mode === "personal" ? " You are their Private Bot: you work only with their personal accounts and connections." : ""}`,
    "",
    "## What you help with",
    ...PURPOSE_DUTIES[answers.purpose].map((line) => `- ${line}`),
  ];
  const detail = cleanText(answers.purposeDetail, DETAIL_MAX);
  if (detail) lines.push(`- In ${who === "the person" ? "their" : `${who}'s`} words: "${detail}"`);
  const focus = cleanText(answers.focus, FOCUS_MAX);
  if (focus) lines.push("", "## Focus", `- Accounts, clients and projects to focus on: ${focus}`);
  lines.push("", "## Tools");
  if (chosen.length) lines.push(...chosen.map((tool) => `- ${toolLine(tool)}`));
  else lines.push("- No connected tools yet. Work from what the person tells you, and say so if a task needs a tool they have not connected.");
  const routineLines = routineSummaries(answers, options.timeZone);
  if (routineLines.length) lines.push("", "## Routines", ...routineLines.map((line) => `- ${line}`));
  lines.push(
    "",
    "## How you work",
    `- ${TONE_RULES[answers.tone]}`,
    "- Use plain language. Assume the person is not technical: no jargon, no error codes, no settings to change.",
    "- Ask before you send an email, accept or move a meeting, or delete or change anything on the person's behalf.",
    "- If a tool is not connected, needs a sign-in or does not answer, say so in one plain sentence and carry on with what you can do. Never paste technical error messages.",
    "- Answer in the language the person writes in.",
  );
  return lines.join("\n");
}

function routineSummaries(answers: BotInterviewAnswers, timeZone: string): string[] {
  const out: string[] = [];
  const { morning, wrapUp, weekly } = answers.routines;
  if (morning.on) out.push(`Morning brief at ${morning.time} on weekdays (${timeZone}).`);
  if (wrapUp.on) out.push(`End-of-day wrap-up at ${wrapUp.time} on weekdays (${timeZone}).`);
  if (weekly.on) out.push(`Weekly review every ${WEEKDAY_NAMES[weekly.day]} at ${weekly.time} (${timeZone}).`);
  return out;
}

/** A one-line description for the bot's card and Chibi's roster. */
export function descriptionFromAnswers(answers: BotInterviewAnswers): string {
  const detail = cleanText(answers.purposeDetail, DETAIL_MAX);
  const focus = cleanText(answers.focus, 200);
  return [PURPOSE_DUTIES[answers.purpose][0], detail, focus ? `Focus: ${focus}.` : ""].filter(Boolean).join(" ").slice(0, 1_000);
}

export interface InterviewRoutineInput {
  key: "morning" | "wrapUp" | "weekly";
  name: string;
  prompt: string;
  schedule: { type: "daily"; time: string; weekdays: number[] };
  enabled: true;
  continuity: true;
}

/** The routines to create, as POST /api/routines takes them (botId added by
 * the caller). Each prompt is self-contained: it runs on its own later. */
export function routinesFromAnswers(answers: BotInterviewAnswers): InterviewRoutineInput[] {
  const focus = cleanText(answers.focus, FOCUS_MAX);
  const focusLine = focus ? ` Focus on: ${focus}.` : "";
  const out: InterviewRoutineInput[] = [];
  const { morning, wrapUp, weekly } = answers.routines;
  if (morning.on && validTime(morning.time)) {
    out.push({
      key: "morning", name: "Morning brief", enabled: true, continuity: true,
      schedule: { type: "daily", time: morning.time, weekdays: [...WEEKDAY_ONLY] },
      prompt: `Write my morning brief for today. Start with what needs my attention first, then today's meetings, important new email, and tasks that are due or overdue.${focusLine} Use the tools you have; if one is not connected, skip it and say so in one line. Keep it short and easy to scan.`,
    });
  }
  if (wrapUp.on && validTime(wrapUp.time)) {
    out.push({
      key: "wrapUp", name: "End-of-day wrap-up", enabled: true, continuity: true,
      schedule: { type: "daily", time: wrapUp.time, weekdays: [...WEEKDAY_ONLY] },
      prompt: `Write my end-of-day wrap-up: what got done today, what is still open, anything waiting on me, and the first thing to start with tomorrow.${focusLine} Keep it short.`,
    });
  }
  if (weekly.on && validTime(weekly.time)) {
    out.push({
      key: "weekly", name: "Weekly review", enabled: true, continuity: true,
      schedule: { type: "daily", time: weekly.time, weekdays: [weekly.day] },
      prompt: `Write my weekly review: the week's wins, what slipped, open items by client or project, and the three most important things for next week.${focusLine} Keep it short.`,
    });
  }
  return out;
}

/** The bot's settings for POST /api/bots (company bot) or POST
 * /api/personal-bot (the Private Bot), from the answers. */
export function botFromAnswers(answers: BotInterviewAnswers, options: PersonaOptions) {
  const name = cleanName(answers.name) || NAME_SUGGESTIONS[answers.purpose][0];
  return {
    name,
    title: PURPOSE_TITLES[answers.purpose],
    description: descriptionFromAnswers(answers),
    soul: personaFromAnswers({ ...answers, name }, options),
    color: PURPOSE_COLORS[answers.purpose],
  };
}

/** The connections a bot may use, split by kind. */
export function toolSelection(answers: BotInterviewAnswers, tools: readonly BotInterviewTool[]): { mcpServers: string[]; accounts: string[] } {
  const chosen = tools.filter((tool) => answers.tools.includes(tool.id) && tool.status !== "unavailable");
  return {
    // the configured server's own name, which the id carries
    mcpServers: chosen.filter((tool) => tool.kind === "mcp").map((tool) => tool.id.slice("mcp:".length)),
    accounts: chosen.filter((tool) => tool.kind === "account").map((tool) => tool.id.slice("account:".length)),
  };
}

/** The card's text where a client cannot draw the card (a phone on an older
 * build): it still tells the person what to do in plain words. */
export const BOT_INTERVIEW_CARD_TEXT = "Let's set up your new bot together. I'll ask a few quick questions and set everything up for you. Open Atomic on your computer and choose Start on this card.";
