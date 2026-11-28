// TypeSafe's Jev, a "System One" decision model (docs/chibitek/engine-tiers.md,
// "Answer checks with Jev"). One endpoint:
//
//   POST https://api.typesafe.ai/v1/systemone
//   Authorization: Bearer <TYPESAFE_API_KEY>
//   { state, model: "jev-latest", questions: { <id>: { type, instructions, criteria? } } }
//
// answers with probabilities, never text:
//
//   { model: "jev-1.13.0", answers: { <id>: { type: "noul", noul: 0.95 } },
//     usage: { input_tokens, output_tokens } }
//
// Three question types: Noul (the probability a yes/no statement is true),
// Choice (pick one option, with the distribution) and Score (a rubric of 2
// to 10 levels, with a probability-weighted value). Jev 1.13.0 costs
// $0.042 per million input tokens (output is free), takes 64k tokens per
// request and 1,200 requests a minute, and reads text only.
//
// This client is for the hot path: one attempt, a 2 second timeout, no
// retries, and a strict parse that rejects anything it does not recognise.
// Errors carry a kind and an HTTP status, never the key or the body.
//
// Only TypeSafe's own API (or, when chosen, the Vercel AI Gateway's
// `typesafe-ai/jev`) is ever called. Unofficial resellers are not.
import type { JevRoute } from "./key.ts";

export const JEV_BASE_URL = "https://api.typesafe.ai";
export const JEV_PATH = "/v1/systemone";
export const JEV_MODEL = "jev-latest";
/** The Vercel AI Gateway route: its OpenAI-style base with the same
 * System One path, and the gateway's model id. Unverified against a live
 * gateway key as of 2026-09-26; see the docs. */
export const JEV_GATEWAY_BASE_URL = "https://ai-gateway.vercel.sh";
export const JEV_GATEWAY_MODEL = "typesafe-ai/jev";
export const JEV_TIMEOUT_MS = 2_000;
/** US dollars per million input tokens (Jev 1.13.0); output is free. */
export const JEV_USD_PER_MILLION_INPUT = 0.042;
/** Jev's per-request budget, in tokens. */
export const JEV_MAX_REQUEST_TOKENS = 64_000;
/** Test seam only: a loopback base URL for a fake Jev. Anything else is ignored. */
export const JEV_TEST_BASE_URL_VARIABLE = "OMB_TEST_JEV_BASE_URL";

export interface NoulQuestion {
  type: "noul";
  instructions: string;
  criteria?: { true?: string; false?: string };
}
export interface ChoiceQuestion {
  type: "choice";
  instructions: string;
  criteria: Record<string, string | null>;
}
export interface ScoreQuestion {
  type: "score";
  instructions: string;
  criteria: string[];
}
export type JevQuestion = NoulQuestion | ChoiceQuestion | ScoreQuestion;

export interface NoulAnswer { type: "noul"; noul: number }
export interface ChoiceAnswer { type: "choice"; choice: string; probabilities: Record<string, number>; confidence: number }
export interface ScoreAnswer { type: "score"; score: number; probabilities: Record<string, number>; confidence: number; legend?: Record<string, string> }
export type JevAnswer = NoulAnswer | ChoiceAnswer | ScoreAnswer;
type AnswerFor<Q> = Q extends NoulQuestion ? NoulAnswer : Q extends ChoiceQuestion ? ChoiceAnswer : Q extends ScoreQuestion ? ScoreAnswer : never;

export interface JevResult<Q extends Record<string, JevQuestion>> {
  /** The versioned model that answered ("jev-1.13.0"). */
  model: string;
  answers: { [K in keyof Q]: AnswerFor<Q[K]> };
  usage: { inputTokens: number; outputTokens: number };
  /** Input tokens times the list price; output is free. */
  costUsd: number;
  latencyMs: number;
}

export type JevErrorKind = "timeout" | "network" | "http" | "parse" | "invalid_request";
export class JevError extends Error {
  readonly kind: JevErrorKind;
  readonly status?: number;
  constructor(kind: JevErrorKind, message: string, status?: number) {
    super(message);
    this.name = "JevError";
    this.kind = kind;
    if (status !== undefined) this.status = status;
  }
}

// ── request builders ─────────────────────────────────────────────────────

export function noulQuestion(instructions: string, criteria?: NoulQuestion["criteria"]): NoulQuestion {
  if (!instructions.trim()) throw new JevError("invalid_request", "a Noul question needs instructions");
  return { type: "noul", instructions, ...(criteria && (criteria.true || criteria.false) ? { criteria: { ...criteria } } : {}) };
}

export function choiceQuestion(instructions: string, criteria: Record<string, string | null>): ChoiceQuestion {
  const options = Object.keys(criteria);
  if (!instructions.trim()) throw new JevError("invalid_request", "a Choice question needs instructions");
  if (options.length < 2 || options.length > 255) throw new JevError("invalid_request", "a Choice question needs 2 to 255 options");
  return { type: "choice", instructions, criteria: { ...criteria } };
}

export function scoreQuestion(instructions: string, levels: readonly string[]): ScoreQuestion {
  if (!instructions.trim()) throw new JevError("invalid_request", "a Score question needs instructions");
  if (levels.length < 2 || levels.length > 10) throw new JevError("invalid_request", "a Score question needs 2 to 10 levels");
  return { type: "score", instructions, criteria: [...levels] };
}

/** A rough token count for budgeting and cost estimates: four characters a token. */
export const estimateTokens = (text: string): number => Math.ceil(text.length / 4);
export const jevCostUsd = (inputTokens: number): number => (Math.max(0, inputTokens) * JEV_USD_PER_MILLION_INPUT) / 1_000_000;

export type JevState = string | Record<string, unknown> | unknown[];

export function requestBody(state: JevState, questions: Record<string, JevQuestion>, route: JevRoute["via"] = "typesafe") {
  return { state, model: route === "vercel-gateway" ? JEV_GATEWAY_MODEL : JEV_MODEL, questions };
}

// ── strict response parsing ──────────────────────────────────────────────

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isProbability = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;

function probabilities(value: unknown, allowed: ReadonlySet<string>): Record<string, number> {
  if (!isRecord(value)) throw new JevError("parse", "probabilities must be an object");
  const out: Record<string, number> = {};
  for (const [key, p] of Object.entries(value)) {
    if (!allowed.has(key)) throw new JevError("parse", `unexpected option in probabilities`);
    if (!isProbability(p)) throw new JevError("parse", "a probability must be a number from 0 to 1");
    out[key] = p;
  }
  return out;
}

function parseAnswer(id: string, question: JevQuestion, value: unknown): JevAnswer {
  if (!isRecord(value)) throw new JevError("parse", `answer ${id} is missing`);
  if (value.type !== question.type) throw new JevError("parse", `answer ${id} has the wrong type`);
  switch (question.type) {
    case "noul":
      if (!isProbability(value.noul)) throw new JevError("parse", `answer ${id}: noul must be a number from 0 to 1`);
      return { type: "noul", noul: value.noul };
    case "choice": {
      const options = new Set(Object.keys(question.criteria));
      if (typeof value.choice !== "string" || !options.has(value.choice)) throw new JevError("parse", `answer ${id}: choice is not one of the options`);
      if (!isProbability(value.confidence)) throw new JevError("parse", `answer ${id}: confidence must be a number from 0 to 1`);
      return { type: "choice", choice: value.choice, probabilities: probabilities(value.probabilities, options), confidence: value.confidence };
    }
    case "score": {
      const levels = new Set(question.criteria.map((_level, index) => String(index)));
      if (typeof value.score !== "number" || !Number.isFinite(value.score) || value.score < 0 || value.score > question.criteria.length - 1) {
        throw new JevError("parse", `answer ${id}: score is out of range`);
      }
      if (!isProbability(value.confidence)) throw new JevError("parse", `answer ${id}: confidence must be a number from 0 to 1`);
      const legend = isRecord(value.legend)
        ? Object.fromEntries(Object.entries(value.legend).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
        : undefined;
      return { type: "score", score: value.score, probabilities: probabilities(value.probabilities, levels), confidence: value.confidence,
        ...(legend ? { legend } : {}) };
    }
  }
}

/** The response, checked against the questions that were asked: every
 * question answered with its own type, values in range, usage counted.
 * Throws a JevError("parse") otherwise. */
export function parseJevResponse<Q extends Record<string, JevQuestion>>(body: unknown, questions: Q): Omit<JevResult<Q>, "costUsd" | "latencyMs"> {
  if (!isRecord(body)) throw new JevError("parse", "the response is not an object");
  if (typeof body.model !== "string" || !body.model) throw new JevError("parse", "the response names no model");
  if (!isRecord(body.answers)) throw new JevError("parse", "the response has no answers");
  if (!isRecord(body.usage) || !isCount(body.usage.input_tokens) || !isCount(body.usage.output_tokens)) {
    throw new JevError("parse", "the response has no usage");
  }
  const answers: Record<string, JevAnswer> = {};
  for (const [id, question] of Object.entries(questions)) answers[id] = parseAnswer(id, question, body.answers[id]);
  return {
    model: body.model,
    answers: answers as JevResult<Q>["answers"],
    usage: { inputTokens: body.usage.input_tokens, outputTokens: body.usage.output_tokens },
  };
}

// ── the client ───────────────────────────────────────────────────────────

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) =>
  Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface JevClientOptions {
  route: JevRoute;
  fetch?: FetchLike;
  timeoutMs?: number;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
}

export interface JevClient {
  ask<Q extends Record<string, JevQuestion>>(state: JevState, questions: Q): Promise<JevResult<Q>>;
}

/** The loopback base URL a test points Jev at, or undefined. Never a remote host. */
export function testBaseUrl(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env[JEV_TEST_BASE_URL_VARIABLE]?.trim();
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]")
      ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

export function jevEndpoint(route: JevRoute["via"], env: NodeJS.ProcessEnv = process.env): string {
  const base = testBaseUrl(env) ?? (route === "vercel-gateway" ? JEV_GATEWAY_BASE_URL : JEV_BASE_URL);
  return `${base}${JEV_PATH}`;
}

export function createJevClient(options: JevClientOptions): JevClient {
  const fetchImpl: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const timeoutMs = options.timeoutMs ?? JEV_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  const endpoint = jevEndpoint(options.route.via, options.env);
  return {
    async ask(state, questions) {
      if (Object.keys(questions).length === 0) throw new JevError("invalid_request", "ask at least one question");
      const body = JSON.stringify(requestBody(state, questions, options.route.via));
      if (estimateTokens(body) > JEV_MAX_REQUEST_TOKENS) throw new JevError("invalid_request", "the request is over Jev's 64k token budget");
      const started = now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response: Awaited<ReturnType<FetchLike>>;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          headers: { authorization: `Bearer ${options.route.key}`, "content-type": "application/json" },
          body,
          signal: controller.signal,
        });
      } catch {
        clearTimeout(timer);
        throw controller.signal.aborted ? new JevError("timeout", `Jev did not answer within ${timeoutMs} ms`) : new JevError("network", "Jev could not be reached");
      }
      let payload: unknown;
      try {
        if (!response.ok) throw new JevError("http", `Jev answered HTTP ${response.status}`, response.status);
        payload = await response.json();
      } catch (error) {
        if (error instanceof JevError) throw error;
        throw controller.signal.aborted ? new JevError("timeout", `Jev did not answer within ${timeoutMs} ms`) : new JevError("parse", "Jev's response is not JSON");
      } finally {
        clearTimeout(timer);
      }
      const parsed = parseJevResponse(payload, questions);
      return { ...parsed, costUsd: jevCostUsd(parsed.usage.inputTokens), latencyMs: Math.max(0, now() - started) };
    },
  };
}
