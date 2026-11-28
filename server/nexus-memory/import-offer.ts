// The Nexus memory-import offer, for Atomic itself (Erick, 2026-11-20).
//
// Every other harness gets one offer the first time Nexus is turned on:
// "Nexus is now connected ... copy all your memories from this harness into
// Nexus?" Atomic gets the same offer, once per person, with one extra step in
// front: check the person is signed in to Chibitek first. Signed out or an
// expired sign-in shows a sign-in prompt, and the offer still follows once
// they have signed in. It never blocks their work: Not now just closes it.
//
// This module only decides what to show. It uses the sign-in the app already
// has (server/stiki-session.ts: accessToken(), then refresh() once) and the
// existing guarded Nexus client; it does not touch tokens, refresh timing or
// the MCP credential files. The offer text is Nexus's (nexus_first_connect,
// harness "atomic"), with the pinned copy below as the fallback. It is the
// text in nexus-memory-import-handoff.md, word for word.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../atomic.ts";
import type { StikiSessionSource } from "../stiki-session.ts";
import { NexusAuthError, type NexusToolClient } from "./client.ts";
import { CONSENT_COPY } from "./import-offer-copy.ts";

export { CONSENT_COPY };

export const IMPORT_HARNESS = "atomic";


export const HANDOFF_PROMPT = `I'm moving my memory into Nexus, my second brain in the cloud, so I keep everything I've established with you no matter which AI I use. Give me everything you have in memory about me and everything I've already shared with you. I mean everything. Don't summarize it away, don't leave anything out, and don't ask me any questions first.

Include all of it:
- Every saved memory, custom instruction, profile detail and preference you hold about me, word for word where you can.
- Who I am: name, role, company, location, time zone, family, background.
- How I want you to work: tone, format, rules, corrections I've given you, things I've told you to always or never do.
- My work: companies, products, projects, goals, plans, decisions and the reasons for them, with dates where you know them.
- People and organizations I've mentioned: who they are, their roles, and how they relate to me.
- Tools, accounts, systems and workflows I use (no passwords, keys or codes).
- Ongoing tasks, open questions and anything I said I'd come back to.
- Anything else I've shared that you would want to know if you were starting fresh tomorrow.

Format: plain Markdown, grouped under headings, one fact per bullet, with the date learned when you know it. Put it in one code block so it can be copied in full. If it's long, keep going across as many messages as it takes until everything is out, then end with the line \`END OF NEXUS MEMORY EXPORT\`.`;

/** What the person's bot is sent when they say Yes: the handoff, word for
 * word, then one separate line asking for the save. */
export function importMessage(handoff: string = HANDOFF_PROMPT): string {
  return `${handoff}\n\n---\nWhen the export is complete, save all of it unchanged to Nexus with the Nexus import_memories tool (harness "${IMPORT_HARNESS}"), then tell me: "Your memories from ${IMPORT_HARNESS} are now in Nexus."`;
}

export type ImportOfferState =
  | { status: "hidden"; reason: "not_connected" | "answered" | "unavailable" | "no_offer" }
  | { status: "signIn"; reason: "signed_out" | "expired" }
  | { status: "offer"; harness: typeof IMPORT_HARNESS; consentCopy: string; message: string; botId: string | null };

type Answered = { state: "declined" | "importing"; at: number };
type Ledger = Record<string, Answered>;

/** A Yes whose export never reached Nexus is offered again after this long. */
export const IMPORTING_RETRY_MS = 24 * 60 * 60_000;

export interface ImportOfferDeps {
  dataDir: string;
  /** A `nexus` connection exists and Nexus is not the person's own (personal) one. */
  enabled: () => boolean;
  session: () => StikiSessionSource;
  client: () => NexusToolClient | null;
  /** The bot that runs the handoff (the Private Bot, else the first bot). */
  botId: () => string | null;
  now?: () => number;
  log?: (message: string) => void;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

export class NexusImportOffer {
  private readonly deps: ImportOfferDeps;
  private readonly path: string;
  private readonly now: () => number;
  private readonly log: (message: string) => void;

  constructor(deps: ImportOfferDeps) {
    this.deps = deps;
    this.path = join(deps.dataDir, "nexus-outbox", "import-offer.json");
    this.now = deps.now ?? Date.now;
    this.log = deps.log ?? ((message) => console.warn(`[nexus-import-offer] ${message}`));
  }

  private ledger(): Ledger {
    try {
      const raw = JSON.parse(readFileSync(this.path, "utf8")) as unknown;
      return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Ledger) : {};
    } catch {
      return {};
    }
  }

  private record(userId: string, entry: Answered): void {
    const next = { ...this.ledger(), [userId]: entry };
    if (!existsSync(dirname(this.path))) mkdirSync(dirname(this.path), { recursive: true });
    writeFileAtomic(this.path, JSON.stringify(next));
  }

  private answered(entry: Answered | undefined): boolean {
    if (!entry) return false;
    return entry.state === "declined" || this.now() - entry.at < IMPORTING_RETRY_MS;
  }

  /** Signed in with a usable token? Renews once; never loops. */
  private async signInState(): Promise<{ userId: string } | { signIn: "signed_out" | "expired" }> {
    const session = this.deps.session();
    const identity = session.identity();
    if (!identity) return { signIn: "signed_out" };
    let token: string | null = null;
    try {
      token = await session.accessToken();
      if (!token && session.refresh) token = await session.refresh();
    } catch {
      token = null;
    }
    return token ? { userId: identity.userId } : { signIn: "expired" };
  }

  /** What to show now. Safe to call on launch and after a sign-in change. */
  async check(): Promise<ImportOfferState> {
    if (!this.deps.enabled()) return { status: "hidden", reason: "not_connected" };
    const signedIn = await this.signInState();
    if ("signIn" in signedIn) {
      // A person who already answered on this computer is not asked to sign in for it.
      const entries = Object.values(this.ledger());
      if (entries.length > 0 && entries.every((entry) => this.answered(entry))) return { status: "hidden", reason: "answered" };
      return { status: "signIn", reason: signedIn.signIn };
    }
    if (this.answered(this.ledger()[signedIn.userId])) return { status: "hidden", reason: "answered" };
    const client = this.deps.client();
    if (!client) return { status: "hidden", reason: "not_connected" };
    let result: Record<string, unknown>;
    try {
      result = await client.call("nexus_first_connect", { harness: IMPORT_HARNESS });
    } catch (error) {
      // The guard already renewed the sign-in once. Still refused: one "Sign in again".
      if (error instanceof NexusAuthError) return { status: "signIn", reason: "expired" };
      this.log(`first-connect check failed: ${error instanceof Error ? error.message : String(error)}`);
      return { status: "hidden", reason: "unavailable" };
    }
    if (result.offer !== true) {
      return { status: "hidden", reason: result.reason === "already_answered" || result.reason === "declined" ? "answered" : "no_offer" };
    }
    const handoff = text(result.handoff_prompt).trim() ? text(result.handoff_prompt) : HANDOFF_PROMPT;
    return {
      status: "offer",
      harness: IMPORT_HARNESS,
      consentCopy: text(result.consent_copy).trim() ? text(result.consent_copy) : CONSENT_COPY,
      message: importMessage(handoff),
      botId: this.deps.botId(),
    };
  }

  /** Yes ("import") or Not now ("decline"). Never throws over Nexus being away. */
  async answer(answer: "import" | "decline"): Promise<{ ok: true }> {
    const identity = this.deps.session().identity();
    const userId = identity?.userId ?? "unknown";
    this.record(userId, { state: answer === "decline" ? "declined" : "importing", at: this.now() });
    if (answer === "decline") {
      try {
        await this.deps.client()?.call("nexus_first_connect", { harness: IMPORT_HARNESS, answer: "decline" });
      } catch (error) {
        this.log(`could not tell Nexus about Not now: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return { ok: true };
  }
}
