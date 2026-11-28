import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { StikiSessionSource } from "../stiki-session.ts";
import { NexusAuthError, NexusUnavailableError, type NexusToolClient } from "./client.ts";
import { CONSENT_COPY, HANDOFF_PROMPT, IMPORTING_RETRY_MS, importMessage, NexusImportOffer } from "./import-offer.ts";

const quoted = (heading: string): string => {
  const doc = readFileSync(new URL("./fixtures/nexus-memory-import-handoff.md", import.meta.url), "utf8");
  const section = doc.split(/^## /m).find((part) => part.startsWith(heading)) ?? "";
  return section
    .split("\n")
    .filter((line) => line.startsWith(">"))
    .map((line) => line.replace(/^> ?/, ""))
    .join("\n");
};

describe("the offer text", () => {
  it("is the handoff document word for word", () => {
    expect(CONSENT_COPY).toBe(quoted("1."));
    expect(HANDOFF_PROMPT).toBe(quoted("2."));
  });
  it("sends the handoff untouched, then one separate save line", () => {
    const message = importMessage();
    expect(message.startsWith(`${HANDOFF_PROMPT}\n\n---\n`)).toBe(true);
    expect(message).toContain('import_memories tool (harness "atomic")');
  });
});

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "import-offer-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

interface Rig {
  offer: NexusImportOffer;
  calls: Array<{ tool: string; args: Record<string, unknown> }>;
  set: (patch: Partial<{ identity: boolean; token: string | null; refreshed: string | null; first: () => Record<string, unknown>; enabled: boolean; client: boolean }>) => void;
  refreshes: () => number;
  clock: { now: number };
}

function rig(): Rig {
  const clock = { now: 1_000_000 };
  const calls: Rig["calls"] = [];
  let refreshCount = 0;
  const cfg = {
    identity: true,
    token: "tok" as string | null,
    refreshed: null as string | null,
    first: (): Record<string, unknown> => ({ success: true, offer: true, harness: "atomic", consent_copy: CONSENT_COPY, handoff_prompt: HANDOFF_PROMPT }),
    enabled: true,
    client: true,
  };
  const session: StikiSessionSource = {
    accessToken: async () => cfg.token,
    refresh: async () => { refreshCount += 1; return cfg.refreshed; },
    identity: () => (cfg.identity ? { userId: "u1", name: "Erick", orgId: null, orgName: null } : null),
    onChange: () => () => {},
  };
  const client: NexusToolClient = {
    call: async (tool, args) => { calls.push({ tool, args }); return cfg.first(); },
    close: async () => {},
  };
  const offer = new NexusImportOffer({
    dataDir: dir,
    enabled: () => cfg.enabled,
    session: () => session,
    client: () => (cfg.client ? client : null),
    botId: () => "bot-1",
    now: () => clock.now,
    log: () => {},
  });
  return { offer, calls, set: (patch) => Object.assign(cfg, patch), refreshes: () => refreshCount, clock };
}

describe("the sign-in check comes first", () => {
  it("shows the offer straight away when the token is valid", async () => {
    const r = rig();
    const state = await r.offer.check();
    expect(state).toMatchObject({ status: "offer", harness: "atomic", consentCopy: CONSENT_COPY, botId: "bot-1" });
    expect(r.calls).toEqual([{ tool: "nexus_first_connect", args: { harness: "atomic" } }]);
    expect(r.refreshes()).toBe(0);
  });

  it("asks for sign-in when signed out, without calling Nexus, then still offers after sign-in", async () => {
    const r = rig();
    r.set({ identity: false, token: null });
    expect(await r.offer.check()).toEqual({ status: "signIn", reason: "signed_out" });
    expect(r.calls).toEqual([]);
    r.set({ identity: true, token: "tok" });
    expect((await r.offer.check()).status).toBe("offer");
  });

  it("renews an expired token once; a renewed token goes straight to the offer", async () => {
    const r = rig();
    r.set({ token: null, refreshed: "new" });
    expect((await r.offer.check()).status).toBe("offer");
    expect(r.refreshes()).toBe(1);
  });

  it("shows one Sign in again when renewing fails, and renews only once per check", async () => {
    const r = rig();
    r.set({ token: null, refreshed: null });
    expect(await r.offer.check()).toEqual({ status: "signIn", reason: "expired" });
    expect(r.refreshes()).toBe(1);
    expect(r.calls).toEqual([]);
  });

  it("shows Sign in again when Nexus still refuses the sign-in after its own renewal", async () => {
    const r = rig();
    r.set({ first: () => { throw new NexusAuthError("401 unauthorized"); } });
    expect(await r.offer.check()).toEqual({ status: "signIn", reason: "expired" });
  });

  it("stays out of the way when Nexus is unreachable or off", async () => {
    const r = rig();
    r.set({ first: () => { throw new NexusUnavailableError("offline"); } });
    expect(await r.offer.check()).toEqual({ status: "hidden", reason: "unavailable" });
    r.set({ enabled: false });
    expect(await r.offer.check()).toEqual({ status: "hidden", reason: "not_connected" });
    r.set({ enabled: true, client: false });
    expect(await r.offer.check()).toEqual({ status: "hidden", reason: "not_connected" });
  });

  it("shows nothing when Nexus has no offer or it was answered", async () => {
    const r = rig();
    r.set({ first: () => ({ success: true, offer: false, reason: "already_answered" }) });
    expect(await r.offer.check()).toEqual({ status: "hidden", reason: "answered" });
    r.set({ first: () => ({ success: true, offer: false, reason: "atomic_skips_import_offer" }) });
    expect(await r.offer.check()).toEqual({ status: "hidden", reason: "no_offer" });
  });

  it("falls back to the pinned copy when Nexus sends none", async () => {
    const r = rig();
    r.set({ first: () => ({ offer: true }) });
    const state = await r.offer.check();
    expect(state).toMatchObject({ status: "offer", consentCopy: CONSENT_COPY, message: importMessage() });
  });
});

describe("answers", () => {
  it("Not now tells Nexus, never offers again, and does not ask a declined person to sign in", async () => {
    const r = rig();
    await r.offer.answer("decline");
    expect(r.calls).toEqual([{ tool: "nexus_first_connect", args: { harness: "atomic", answer: "decline" } }]);
    expect(await r.offer.check()).toEqual({ status: "hidden", reason: "answered" });
    r.set({ identity: false, token: null });
    expect(await r.offer.check()).toEqual({ status: "hidden", reason: "answered" });
  });

  it("Not now still works when Nexus is away", async () => {
    const r = rig();
    r.set({ first: () => { throw new NexusUnavailableError("offline"); } });
    await expect(r.offer.answer("decline")).resolves.toEqual({ ok: true });
    expect(await r.offer.check()).toEqual({ status: "hidden", reason: "answered" });
  });

  it("Yes is not offered again while the import runs, but is after a day if Nexus never got it", async () => {
    const r = rig();
    await r.offer.answer("import");
    expect(r.calls).toEqual([]); // the bot's import_memories writes Nexus's answer marker
    expect(await r.offer.check()).toEqual({ status: "hidden", reason: "answered" });
    r.clock.now += IMPORTING_RETRY_MS + 1;
    expect((await r.offer.check()).status).toBe("offer");
  });
});
