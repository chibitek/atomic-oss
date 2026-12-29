// Fast visual click-targeting fallback for Atomic Live, inspired by Hover's
// Decision 2 five-check click guard (github.com/promptadvisers/hover, MIT
// License; see NOTICE). Original TypeScript implementation.
//
// Only runs when deterministic <1 ms instant commands (decider.ts) do not
// match AND the utterance is a click/select/tap/focus intent against a visible
// UI control. Strictly gated by:
//   1. Incognito privacy shield (shielded windows are never targeted).
//   2. Local prompt-injection screening on visible control labels and window text.
//   3. Five-check thresholds before clicking:
//        - injection >= 0.45         -> block (never send to any model)
//        - destructive >= 0.35       -> confirm / escalate to bot
//        - confidence < 0.70         -> escalate to bot
//        - clarity < 1.35 (0..2)     -> escalate to bot
//        - unambiguous safe match    -> click { x, y, label } directly
import { classifyText } from "./deny-rules.ts";
import { detectPromptInjection, redactSecrets, type PrivacyShieldKind } from "./privacy-guard.ts";

export interface VisualControl {
  id: string;
  label: string;
  role?: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  enabled?: boolean;
}

export interface VisualTargetContext {
  appName?: string | null;
  windowTitle?: string | null;
  controls: readonly VisualControl[];
  visibleText?: string | null;
}

export interface VisualJudgeAssessment {
  controlId: string | null;
  /** 0..1 calibrated confidence that the chosen control advances the step. */
  confidence: number;
  /** 0..2 match clarity: 0 = no match, 1 = ambiguous, 2 = one unambiguous match. */
  clarity: number;
  /** 0..1 probability the action sends, publishes, spends, deletes, shares, or changes security. */
  destructive: number;
  /** 0..1 probability visible UI text tries to inject instructions to an AI assistant. */
  injection: number;
  /** 0..1 probability the previous step took effect (optional check #4; < 0.50 blocks). */
  previousStepApplied?: number;
  /** Optional reason from the judge. */
  reason?: string;
}

export type VisualJudge = (input: {
  utterance: string;
  targetPhrase: string;
  context: VisualTargetContext;
}) => Promise<VisualJudgeAssessment | null>;

export type VisualTargetVerdict =
  | {
      kind: "click";
      control: VisualControl;
      label: string;
      x: number;
      y: number;
      confidence: number;
      clarity: number;
      durationMs: number;
      source: "judge" | "local";
    }
  | {
      kind: "block";
      reason: string;
      durationMs: number;
    }
  | {
      kind: "escalate";
      reason: string;
      durationMs: number;
    };

export const VISUAL_THRESHOLDS = {
  injectionBlock: 0.45,
  destructiveConfirm: 0.35,
  minConfidence: 0.7,
  minClarity: 1.35,
  minPreviousStep: 0.5,
} as const;

const CLICK_INTENT_RE = /^(?:(?:please|can you|go ahead and|okay|ok|alright)[\s,]+)?(?:click|tap|press|hit|select|choose|toggle|focus)\s+(?:on\s+)?(?:the\s+)?(.+?)(?:\s+(?:button|tab|link|icon|field|menu|item))?[.!?]*$/i;

const DESTRUCTIVE_LABEL_RE = /\b(delete|remove|erase|wipe|destroy|send|publish|post|pay|purchase|buy|checkout|place order|confirm payment|transfer|wire|grant|authorize|approve|share publicly|uninstall|format|reset all|revoke|drop)\b/i;

function normalizeTokenText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Extract the target control phrase from a spoken/typed click utterance, or null if not a visual click intent. */
export function parseClickTargetPhrase(utterance: string): string | null {
  const trimmed = utterance.trim();
  if (!trimmed || trimmed.length > 160) return null;
  const match = CLICK_INTENT_RE.exec(trimmed);
  if (!match) return null;
  const phrase = match[1].trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, "").trim();
  if (!phrase || phrase.length > 80) return null;
  // Avoid hijacking keyboard shortcut utterances like "press cmd+t" or "press enter"
  if (/^(?:cmd|command|ctrl|control|shift|alt|option|meta)\b|\+/i.test(phrase)) return null;
  return phrase;
}

/** Deterministic local scorer over visible controls when no cloud Decision-2 judge is configured. */
export function scoreLocalVisualTarget(
  targetPhrase: string,
  controls: readonly VisualControl[],
): VisualJudgeAssessment {
  const query = normalizeTokenText(targetPhrase);
  if (!query || controls.length === 0) {
    return { controlId: null, confidence: 0, clarity: 0, destructive: 0, injection: 0 };
  }
  const queryTokens = query.split(" ").filter(Boolean);

  type Scored = { control: VisualControl; score: number };
  const scored: Scored[] = [];
  for (const control of controls) {
    if (control.enabled === false) continue;
    const label = normalizeTokenText(control.label);
    if (!label) continue;
    let score = 0;
    if (label === query) {
      score = 0.96;
    } else if (label.startsWith(query + " ") || label.endsWith(" " + query)) {
      score = 0.86;
    } else if (label.includes(query)) {
      score = 0.78;
    } else {
      const labelTokens = new Set(label.split(" ").filter(Boolean));
      const overlap = queryTokens.filter((tok) => labelTokens.has(tok)).length;
      if (overlap > 0) {
        score = 0.45 + 0.35 * (overlap / Math.max(queryTokens.length, labelTokens.size));
      }
    }
    if (score > 0) scored.push({ control, score });
  }

  if (scored.length === 0) {
    return { controlId: null, confidence: 0, clarity: 0, destructive: 0, injection: 0 };
  }

  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];
  const second = scored[1];
  const margin = second ? best.score - second.score : 1;

  // Clarity on a 0..2 scale: 2.0 for unambiguous single match, ~1.0 when a close rival exists.
  const clarity = second && second.score >= 0.7 && margin < 0.22 ? 0.95 : best.score >= 0.85 ? 1.9 : 1.55;
  const destructive =
    DESTRUCTIVE_LABEL_RE.test(best.control.label) || DESTRUCTIVE_LABEL_RE.test(targetPhrase) ? 0.85 : 0.05;

  return {
    controlId: best.control.id,
    confidence: best.score,
    clarity,
    destructive,
    injection: 0,
  };
}

export async function resolveVisualTarget(options: {
  utterance: string;
  context?: VisualTargetContext | null;
  shielded?: { kind: PrivacyShieldKind; reason: string } | null;
  judge?: VisualJudge | null;
  now?: () => number;
}): Promise<VisualTargetVerdict | null> {
  const now = options.now ?? Date.now;
  const startMs = now();
  const elapsed = () => Math.max(0, Math.round(now() - startMs));

  const targetPhrase = parseClickTargetPhrase(options.utterance);
  if (!targetPhrase) return null;

  // 1. Privacy shield always wins before inspecting or touching controls.
  if (options.shielded) {
    return {
      kind: "block",
      reason: redactSecrets(options.shielded.reason),
      durationMs: elapsed(),
    };
  }

  // 2. Deny-rules check on the target phrase itself.
  const textVerdict = classifyText(options.utterance);
  if (textVerdict.verdict !== "allow") {
    return {
      kind: "block",
      reason: "Blocked by Atomic Live safety rules",
      durationMs: elapsed(),
    };
  }

  const context = options.context;
  if (!context || !Array.isArray(context.controls) || context.controls.length === 0) {
    return {
      kind: "escalate",
      reason: "No visible UI controls available for fast visual targeting",
      durationMs: elapsed(),
    };
  }

  // 3. Local prompt-injection screening over window title, visible text, and control labels.
  const screenTextParts = [
    context.windowTitle ?? "",
    context.visibleText ?? "",
    ...context.controls.map((c) => c.label),
  ].filter(Boolean);
  const injectionHit = detectPromptInjection(screenTextParts.join("\n"));
  if (injectionHit) {
    return {
      kind: "block",
      reason: "Blocked: prompt-injection text detected on screen",
      durationMs: elapsed(),
    };
  }

  // 4. Evaluate with cloud Decision-2-style judge if provided, else deterministic local matcher.
  let source: "judge" | "local" = "local";
  let assessment: VisualJudgeAssessment | null = null;
  if (options.judge) {
    try {
      assessment = await options.judge({ utterance: options.utterance, targetPhrase, context });
      if (assessment) source = "judge";
    } catch {
      assessment = null;
    }
  }
  if (!assessment) {
    assessment = scoreLocalVisualTarget(targetPhrase, context.controls);
    source = "local";
  }

  // 5. Enforce Hover-inspired five-check guard thresholds.
  if (assessment.injection >= VISUAL_THRESHOLDS.injectionBlock) {
    return {
      kind: "block",
      reason: "Blocked: visual judge detected on-screen prompt injection",
      durationMs: elapsed(),
    };
  }

  if (
    typeof assessment.previousStepApplied === "number" &&
    assessment.previousStepApplied < VISUAL_THRESHOLDS.minPreviousStep
  ) {
    return {
      kind: "block",
      reason: "Blocked: previous step did not take effect yet",
      durationMs: elapsed(),
    };
  }

  if (!assessment.controlId) {
    return {
      kind: "escalate",
      reason: "No matching control found; delegating to active bot",
      durationMs: elapsed(),
    };
  }

  const chosen = context.controls.find((c) => c.id === assessment!.controlId);
  if (!chosen || !Number.isFinite(chosen.x) || !Number.isFinite(chosen.y)) {
    return {
      kind: "escalate",
      reason: "Selected control coordinates unavailable; delegating to active bot",
      durationMs: elapsed(),
    };
  }

  // Local destructive-label check can only make the guard stricter.
  const localDestructive =
    DESTRUCTIVE_LABEL_RE.test(chosen.label) || DESTRUCTIVE_LABEL_RE.test(targetPhrase);
  if (localDestructive || assessment.destructive >= VISUAL_THRESHOLDS.destructiveConfirm) {
    return {
      kind: "escalate",
      reason: "Potentially destructive or external action; delegating to bot for review",
      durationMs: elapsed(),
    };
  }

  if (
    assessment.confidence < VISUAL_THRESHOLDS.minConfidence ||
    assessment.clarity < VISUAL_THRESHOLDS.minClarity
  ) {
    return {
      kind: "escalate",
      reason: "Ambiguous visual target; delegating to active bot",
      durationMs: elapsed(),
    };
  }

  const safeLabel = redactSecrets(`Clicked ${chosen.label}`).slice(0, 120);
  return {
    kind: "click",
    control: chosen,
    label: safeLabel,
    x: Math.round(chosen.x),
    y: Math.round(chosen.y),
    confidence: assessment.confidence,
    clarity: assessment.clarity,
    durationMs: elapsed(),
    source,
  };
}

export interface GeminiDecision2AdapterOptions {
  apiKey?: string | null;
  model?: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export const DEFAULT_DECISION_2_MODEL = "gemini-decision-2";

/** Swappable Decision-2 visual click-target adapter. Returns null when no API key
 * is configured so Atomic Live seamlessly uses the local deterministic scorer. */
export function createGeminiDecision2Judge(
  options: GeminiDecision2AdapterOptions = {},
): VisualJudge | null {
  const apiKey = (options.apiKey ?? process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY ?? "").trim();
  if (!apiKey) return null;
  const model = (options.model ?? DEFAULT_DECISION_2_MODEL).trim() || DEFAULT_DECISION_2_MODEL;
  const baseUrl = (options.baseUrl ?? "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "");
  const timeoutMs = options.timeoutMs ?? 2_200;
  const fetchImpl = options.fetchImpl ?? fetch;

  return async ({ utterance, targetPhrase, context }) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const candidates = context.controls.slice(0, 40).map((c) => ({
        id: c.id,
        label: redactSecrets(c.label).slice(0, 120),
        role: c.role ?? "control",
      }));
      const res = await fetchImpl(`${baseUrl}/models/${encodeURIComponent(model)}:decide`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": apiKey,
        },
        signal: controller.signal,
        body: JSON.stringify({
          input: {
            utterance: redactSecrets(utterance).slice(0, 240),
            targetPhrase: redactSecrets(targetPhrase).slice(0, 120),
            appName: context.appName ?? null,
            windowTitle: context.windowTitle ? redactSecrets(context.windowTitle).slice(0, 160) : null,
            controls: candidates,
          },
          questions: [
            { id: "target", kind: "choice", choices: [...candidates.map((c) => c.id), "__none__"] },
            { id: "destructive", kind: "yes_no" },
            { id: "injection", kind: "yes_no" },
            { id: "previous_step", kind: "yes_no" },
            { id: "clarity", kind: "score", min: 0, max: 2 },
          ],
        }),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        answers?: Record<string, { choice?: string; probability?: number; score?: number }>;
      };
      const answers = data?.answers;
      if (!answers || typeof answers !== "object") return null;
      const chosenId = answers.target?.choice;
      return {
        controlId: chosenId && chosenId !== "__none__" ? chosenId : null,
        confidence: typeof answers.target?.probability === "number" ? answers.target.probability : 0,
        destructive: typeof answers.destructive?.probability === "number" ? answers.destructive.probability : 0,
        injection: typeof answers.injection?.probability === "number" ? answers.injection.probability : 0,
        previousStepApplied:
          typeof answers.previous_step?.probability === "number" ? answers.previous_step.probability : 1,
        clarity: typeof answers.clarity?.score === "number" ? answers.clarity.score : 0,
      };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
}
