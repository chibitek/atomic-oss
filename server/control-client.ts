// The proxy-side half of computer control. The harness keeps the record of
// who is driving (server/computer-control.ts); the per-turn computer
// processes consult it through this client before acting, because the
// action paths themselves never traverse the harness — a box click goes
// straight to the box's REST API, and a Local VM / VPS click rides a
// transparent stdio bridge into Cua Driver.
//
// Failure posture: CLOSED once configured. A missing/expired turn capability
// must never be interpreted as "the person released control": that would let
// a stale computer proxy resume acting underneath them. An unconfigured
// client remains disengaged because there is no control surface to consult.
//
// The state is cached briefly so a computer_batch of two dozen actions
// doesn't turn into two dozen loopback round trips.

export interface ControlState {
  /** The person is driving; actions must be refused, not queued. */
  held: boolean;
  /** A help request the person has neither answered nor dismissed. */
  helpOpen: boolean;
  /** A different thread owns the same physical computer, not a human hold. */
  blockedReason?: string;
  /** Nobody could say who is driving: the check failed, was refused, or gave
   * an unreadable answer. Held, because unknown is never permission. */
  unconfirmed?: boolean;
  /** This turn's claim on the computer is still landing (queued behind
   * another turn, or the desktop is starting): the bridge may hold the one
   * tool call and ask again instead of refusing it outright. */
  pending?: boolean;
}

export interface ControlClient {
  /** Current state, cached for `cacheMs`. `fresh` bypasses the cache —
   * the wait loop in request-help polls with it so a hand-back is seen
   * within one poll interval, not one poll interval plus the cache. */
  state(fresh?: boolean): Promise<ControlState>;
  /** Surface the bot's plea in the app. Returns its expiry id, or null when
   * the harness could not be told. */
  requestHelp(reason: string): Promise<string | null>;
  /** Close only the unanswered plea opened by this client. */
  expireHelp(requestId: string): Promise<void>;
  readonly configured: boolean;
}

const DISENGAGED: ControlState = { held: false, helpOpen: false };

/** Two tries: the server can be busy for a few seconds, and the read changes
 * nothing, so asking again is safe. Together they stay under a minute even
 * after a full PENDING_CLAIM_WAIT_MS (mcp-bridge.ts). */
const READ_TIMEOUTS_MS = [2_000, 6_000] as const;
const READ_RETRY_DELAY_MS = 200;

const unconfirmed = (blockedReason: string): ControlState => ({ held: true, helpOpen: false, unconfirmed: true, blockedReason });

/** No person is involved here, and the text must not say one is. `cause` is a
 * short code with no credential in it. */
export const controlUnconfirmedText = (cause: string): string =>
  `Atomic could not confirm that this computer is free (${cause}), so this call was NOT performed. ` +
  "This does not mean a person has taken control. " +
  "Take a fresh screenshot and try again; if it is refused again, tell the person Atomic could not check the computer.";
export const CONTROL_EXPIRED_TEXT =
  "This turn's access to the computer has ended, so this call was NOT performed. " +
  "This does not mean a person has taken control. " +
  "Do not retry it in this turn; tell the person what is left to do so they can continue it with a new message.";

export function createControlClient(options?: {
  url?: string;
  /** A function is read per request: the turn token rotates (turn-token.ts). */
  token?: string | (() => string);
  cacheMs?: number;
  fetchImpl?: typeof fetch;
}): ControlClient {
  const url = options?.url ?? process.env.OMB_CONTROL_URL ?? "";
  const given = options?.token ?? process.env.OMB_CONTROL_TOKEN ?? "";
  const token = typeof given === "function" ? given : () => given;
  const cacheMs = options?.cacheMs ?? 750;
  const fetchImpl = options?.fetchImpl ?? fetch;
  const configured = Boolean(url && token());
  const headers = (bearer = token()) => ({ authorization: `Bearer ${bearer}`, "content-type": "application/json" });

  let cachedAt = 0;
  let cached: ControlState = DISENGAGED;

  async function readOnce(timeoutMs: number): Promise<{ state: ControlState; retry: boolean }> {
    const bearer = token();
    try {
      const res = await fetchImpl(url, { headers: headers(bearer), signal: AbortSignal.timeout(timeoutMs) });
      // A refused credential is final, unless the turn token rotated under this request.
      if (res.status === 401 || res.status === 403) return { state: unconfirmed(CONTROL_EXPIRED_TEXT), retry: token() !== bearer };
      if (!res.ok) return { state: unconfirmed(controlUnconfirmedText(`HTTP ${res.status}`)), retry: res.status >= 500 };
      const body: any = await res.json().catch(() => null);
      if (typeof body?.held !== "boolean" || typeof body?.helpOpen !== "boolean") {
        return { state: unconfirmed(controlUnconfirmedText("unreadable answer")), retry: true };
      }
      return {
        retry: false,
        state: {
          held: body.held,
          helpOpen: body.helpOpen,
          ...(typeof body.blockedReason === "string" && body.blockedReason.trim() ? { blockedReason: body.blockedReason } : {}),
          ...(body.pending === true ? { pending: true } : {}),
        },
      };
    } catch (error) {
      const timedOut = (error as Error)?.name === "TimeoutError";
      return { state: unconfirmed(controlUnconfirmedText(timedOut ? "no answer in time" : "no connection")), retry: true };
    }
  }

  async function read(): Promise<ControlState> {
    let last = await readOnce(READ_TIMEOUTS_MS[0]);
    for (const timeoutMs of READ_TIMEOUTS_MS.slice(1)) {
      if (!last.retry) break;
      await new Promise((resolve) => setTimeout(resolve, READ_RETRY_DELAY_MS));
      last = await readOnce(timeoutMs);
    }
    return last.state;
  }

  return {
    configured,
    async state(fresh = false): Promise<ControlState> {
      if (!configured) return DISENGAGED;
      const now = Date.now();
      if (!fresh && now - cachedAt < cacheMs) return cached;
      cached = await read();
      cachedAt = Date.now();
      return cached;
    },
    async requestHelp(reason: string): Promise<string | null> {
      if (!configured) return null;
      try {
        const res = await fetchImpl(url, {
          method: "POST",
          headers: headers(),
          body: JSON.stringify({ reason }),
          signal: AbortSignal.timeout(2_000),
        });
        if (!res.ok) return null;
        const body: any = await res.json().catch(() => null);
        return typeof body?.requestId === "string" && body.requestId ? body.requestId : null;
      } catch {
        return null;
      }
    },
    async expireHelp(requestId: string): Promise<void> {
      if (!configured || !requestId) return;
      try {
        await fetchImpl(url, {
          method: "DELETE",
          headers: headers(),
          body: JSON.stringify({ requestId }),
          signal: AbortSignal.timeout(2_000),
        });
      } catch {
        // Best effort: the harness also clears the in-memory request on
        // release/restart, and an unavailable harness cannot show the card.
      }
    },
  };
}

/** The one sentence every action refused for a PERSON's hold gets (any other
 * cause carries its own blockedReason). Deliberately does not vary
 * per tool: the model needs the same three facts every time — nothing
 * happened, don't retry blindly, and how to wait properly. */
export const CONTROL_REFUSAL =
  "A person has taken control of this computer, so this call was NOT performed. " +
  "Do not retry it — the screen is changing under their hands. " +
  "Call computer_request_help (no reason needed) to wait for them to finish, " +
  "then take a fresh screenshot before your next action.";

/** The bridge-gated computers (Local VM, VPS) speak Cua Driver's own tool
 * surface, which has no wait tool to point at — so the guidance is to
 * pause, not to call anything. */
export const CONTROL_REFUSAL_PLAIN =
  "A person has taken control of this computer, so this call was NOT performed. " +
  "Do not retry it — the screen is changing under their hands. " +
  "Pause this task, tell the person you are waiting for them to hand control back, " +
  "and take a fresh screenshot before your next action once they have.";
