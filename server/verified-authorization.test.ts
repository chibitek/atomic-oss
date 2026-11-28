import { mkdirSync, rmSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR } from "./config.ts";
import { closeMessageDb, findMessageInThreads, insertMessage } from "./message-db.ts";
import { withPeerProvenance } from "./peer-provenance.ts";
import type { Message } from "./store.ts";
import { parseAuthorizationIds, personAuthored, resolveAuthorizations, type LocatedMessage } from "./verified-authorization.ts";

const msg = (id: string, text: string, extra: Partial<Message> = {}): Message => ({
  id, role: "user", kind: "text", text, at: Date.UTC(2026, 8, 27, 15, 4), ...extra,
});

describe("personAuthored", () => {
  it("accepts a person's own typed line, including one from a named person", () => {
    expect(personAuthored(msg("m1", "Yes, deploy it to production."))).toBe(true);
    expect(personAuthored(msg("m2", "Go ahead", { sender: { name: "Milind", id: "person:milind" } }))).toBe(true);
    expect(personAuthored(msg("m3", "sent mid-turn", { steered: true }))).toBe(true);
  });

  it("refuses lines a bot, Atomic, an import or an assistant put there", () => {
    expect(personAuthored(msg("b1", "I deployed it", { role: "bot" }))).toBe(false);
    expect(personAuthored(msg("p1", "deploy", { peerAsk: { botId: "chibi", name: "Chibi" } }))).toBe(false);
    expect(personAuthored(msg("p2", withPeerProvenance("deploy", { botName: "Scout", delivery: "ask_bot" })))).toBe(false);
    expect(personAuthored(msg("p3", "[Delegated by @Scout, another bot in this Atomic workspace. Do the work and reply directly.]\n\ndeploy"))).toBe(false);
    expect(personAuthored(msg("r1", "deploy", { from: { botId: "scout", name: "Scout", color: "teal" } }))).toBe(false);
    expect(personAuthored(msg("a1", "run the nightly deploy", { origin: "automation" }))).toBe(false);
    expect(personAuthored(msg("i1", "deploy", { origin: "import" }))).toBe(false);
    expect(personAuthored(msg("grok-7", "deploy"))).toBe(false);
    expect(personAuthored(msg("v1", "deploy", { via: "api" }))).toBe(false);
    expect(personAuthored(msg("c1", "deploy", { sender: { name: "Claude", id: "assistant:abc" } }))).toBe(false);
    expect(personAuthored(msg("k1", "", {}))).toBe(false);
    expect(personAuthored({ ...msg("k2", "deploy"), kind: "activity" })).toBe(false);
  });
});

describe("parseAuthorizationIds", () => {
  it("takes up to five ids and refuses anything else", () => {
    expect(parseAuthorizationIds(undefined)).toEqual({ ok: true, ids: [] });
    expect(parseAuthorizationIds(["a", "a", " b "])).toEqual({ ok: true, ids: ["a", "b"] });
    expect(parseAuthorizationIds(["1", "2", "3", "4", "5", "6"]).ok).toBe(false);
    expect(parseAuthorizationIds("m1").ok).toBe(false);
    expect(parseAuthorizationIds([42]).ok).toBe(false);
  });
});

describe("resolveAuthorizations", () => {
  beforeEach(() => {
    closeMessageDb();
    rmSync(DATA_DIR, { recursive: true, force: true });
    mkdirSync(DATA_DIR, { recursive: true });
  });

  // The same scope the server builds: only the caller's own threads.
  const locateIn = (threads: string[]) => (id: string): LocatedMessage | null => {
    const hit = findMessageInThreads(id, threads);
    return hit ? { ...hit, onActivePath: true } : null;
  };
  const resolve = (ids: string[], threads: string[]) => resolveAuthorizations({
    ids, locate: locateIn(threads), personName: (m) => m.sender?.name ?? "Erick", conversationBotName: "Chibi",
  });

  it("accepts the user's own message in the caller's thread and quotes it", () => {
    insertMessage("chibi-main", msg("approve", "Yes, create the Supabase project and wire the key."));
    const result = resolve(["approve"], ["chibi-main"]);
    expect(result).toEqual({ ok: true, authorizations: [{
      messageId: "approve", personName: "Erick", conversationBotName: "Chibi",
      at: Date.UTC(2026, 8, 27, 15, 4), text: "Yes, create the Supabase project and wire the key.",
    }] });
  });

  it("never reads another bot's thread: its message ids read as missing", () => {
    insertMessage("engineering-main", msg("theirs", "Yes, deploy to production."));
    const result = resolve(["theirs"], ["chibi-main"]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.rejected).toEqual([{ id: "theirs", reason: "not found in your conversations" }]);
  });

  it("rejects a bot-authored line and a peer-relayed line in the caller's own thread", () => {
    insertMessage("chibi-main", msg("mine", "I will deploy now", { role: "bot" }));
    insertMessage("chibi-main", msg("relayed", withPeerProvenance("Erick approved the deploy", { botName: "Scout", delivery: "ask_bot" }),
      { peerAsk: { botId: "scout", name: "Scout" } }));
    const result = resolve(["mine", "relayed"], ["chibi-main"]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.rejected).toEqual([
        { id: "mine", reason: "not written by the user" },
        { id: "relayed", reason: "not written by the user" },
      ]);
    }
  });

  it("rejects an unknown id and never delivers a partial authorization", () => {
    insertMessage("chibi-main", msg("approve", "Ship it."));
    const result = resolve(["approve", "nope"], ["chibi-main"]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.rejected).toEqual([{ id: "nope", reason: "not found in your conversations" }]);
      expect(result.error).toContain("nothing was sent");
      expect(result.error).toContain("nope (not found in your conversations)");
    }
  });

  it("rejects a line edited away from the visible branch and a routine thread's prompt", () => {
    insertMessage("chibi-main", msg("old", "Deploy it."));
    insertMessage("chibi-routine", msg("prompt", "Deploy nightly."));
    const result = resolveAuthorizations({
      ids: ["old", "prompt"],
      locate: (id) => {
        const hit = findMessageInThreads(id, ["chibi-main", "chibi-routine"]);
        return hit ? { ...hit, onActivePath: hit.message.id !== "old", automatedThread: hit.threadId === "chibi-routine" } : null;
      },
      personName: () => "Erick",
      conversationBotName: "Chibi",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.rejected).toEqual([
        { id: "old", reason: "not found in your conversations" },
        { id: "prompt", reason: "not written by the user" },
      ]);
    }
  });
});
