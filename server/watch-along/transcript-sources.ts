// Watch-Along transcript providers (docs/chibitek/watch-along/spec.md,
// "Transcript sources"). Every source sits behind one interface and has its
// own kill switch, so one path (the unofficial public transcript page above
// all) can be turned off without a new build. Pure code, no model calls.
//
// Order (decision 1, Oct 7, 2026): official captions when the person can edit
// the channel, then the public transcript page, then on-device speech, then a
// pasted transcript. "none" means the session runs in metadata mode.

import type { WatchTranscriptSource } from "../../shared/watch-along.ts";

export type TranscriptSource = WatchTranscriptSource;
export type TranscriptSourceId = Exclude<TranscriptSource, "none">;

/** Kill switch ids as they appear in settings, managed preferences and the
 * remote flag document. */
export const KILL_SWITCH_IDS: Readonly<Record<TranscriptSourceId, string>> = Object.freeze({
  "owned-captions": "ownedCaptions",
  "public-transcript": "publicTranscript",
  "on-device": "onDeviceSpeech",
  pasted: "pastedTranscript",
});

export const DEFAULT_SOURCE_ORDER: readonly TranscriptSourceId[] = Object.freeze([
  "owned-captions",
  "public-transcript",
  "on-device",
  "pasted",
]);

export interface TranscriptSegment {
  startMs: number;
  endMs: number;
  text: string;
}

export interface TranscriptRequest {
  videoId: string;
  /** Preferred caption language, BCP 47. */
  language?: string;
  signal?: AbortSignal;
}

export interface TranscriptResult {
  source: TranscriptSourceId;
  segments: TranscriptSegment[];
  /** Language the source returned, when it says. */
  language?: string;
  /** Segments arrive while the video plays (on-device speech), so an empty
   * list at the start still means this source is in use. */
  live?: boolean;
}

export interface TranscriptProvider {
  id: TranscriptSourceId;
  /** Cheap check that needs no network: is this source usable here at all
   * (signed in, engine installed, transcript pasted)? */
  available(request: TranscriptRequest): boolean | Promise<boolean>;
  /** Segments, or null when this source has nothing for the video. Throws
   * only on a real failure; the registry treats both as "try the next". */
  fetch(request: TranscriptRequest): Promise<TranscriptResult | null>;
}

/** The three inputs a kill switch reads. `false` anywhere turns the source
 * off; off always wins. A missing value means "no opinion". */
export interface KillSwitchInputs {
  settings?: Partial<Record<string, boolean>>;
  managed?: Partial<Record<string, boolean>>;
  remote?: Partial<Record<string, boolean>>;
}

export interface TranscriptPolicy {
  /** HIPAA mode: nothing that leaves the Mac. */
  hipaa: boolean;
  /** Signed in with a Chibitek account (decision 6). */
  chibitekSignedIn: boolean;
}

/** Sources that send a request off the Mac. Skipped in HIPAA mode. */
const NETWORK_SOURCES: ReadonlySet<TranscriptSourceId> = new Set(["owned-captions", "public-transcript"]);

/** Whether a source may run, from its kill switch inputs and the policy. */
export function sourceEnabled(id: TranscriptSourceId, inputs: KillSwitchInputs, policy: TranscriptPolicy): boolean {
  const key = KILL_SWITCH_IDS[id];
  if ([inputs.remote, inputs.managed, inputs.settings].some((layer) => layer?.[key] === false)) return false;
  if (policy.hipaa && NETWORK_SOURCES.has(id)) return false;
  // The unofficial page is on by default only for Chibitek-signed-in people.
  if (id === "public-transcript") {
    const explicit = [inputs.remote, inputs.managed, inputs.settings].some((layer) => layer?.[key] === true);
    return policy.chibitekSignedIn || explicit;
  }
  return true;
}

/** The Android app client path inside the public provider has its own
 * switch. Decision of Oct 13, 2026 (spec, "Decisions recorded"): on for
 * Chibitek-signed-in people only, until legal review. Any layer's `false`
 * turns it off, and no layer turns it on for anyone else. */
export const APP_CLIENT_SWITCH = "allowAppClient";

export function appClientEnabled(inputs: KillSwitchInputs, policy: TranscriptPolicy): boolean {
  if (!sourceEnabled("public-transcript", inputs, policy)) return false;
  if ([inputs.remote, inputs.managed, inputs.settings].some((layer) => layer?.[APP_CLIENT_SWITCH] === false)) return false;
  return policy.chibitekSignedIn;
}

export interface ResolveOutcome {
  result: TranscriptResult | null;
  source: TranscriptSource;
  /** One entry per provider looked at, for counts-only telemetry. */
  attempts: Array<{ id: TranscriptSourceId; outcome: "disabled" | "unavailable" | "empty" | "failed" | "used" }>;
}

/** Walk the providers in order until one returns segments. Kill switches and
 * the policy are read here, before each provider, so a switch flipped
 * mid-session holds from the next lookup without a restart. */
export async function resolveTranscript(
  providers: readonly TranscriptProvider[],
  request: TranscriptRequest,
  readInputs: () => KillSwitchInputs,
  policy: TranscriptPolicy,
  order: readonly TranscriptSourceId[] = DEFAULT_SOURCE_ORDER,
): Promise<ResolveOutcome> {
  const byId = new Map(providers.map((provider) => [provider.id, provider]));
  const attempts: ResolveOutcome["attempts"] = [];
  for (const id of order) {
    const provider = byId.get(id);
    if (!provider) continue;
    if (!sourceEnabled(id, readInputs(), policy)) {
      attempts.push({ id, outcome: "disabled" });
      continue;
    }
    if (!(await provider.available(request))) {
      attempts.push({ id, outcome: "unavailable" });
      continue;
    }
    let result: TranscriptResult | null = null;
    try {
      result = await provider.fetch(request);
    } catch {
      attempts.push({ id, outcome: "failed" });
      continue;
    }
    if (!result || (!result.segments.length && !result.live)) {
      attempts.push({ id, outcome: "empty" });
      continue;
    }
    attempts.push({ id, outcome: "used" });
    return { result, source: id, attempts };
  }
  return { result: null, source: "none", attempts };
}
