// Delegated Full access is derived from the Chief's live level at each turn.
// The fixture wires the module the way server/index.ts does: the recipient's
// level for a turn is Full while the recorded source still passes it on,
// otherwise whatever is saved on the recipient's own thread.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { delegationInheritsFullAccess } from "./auto-approve.ts";
import {
  DelegatedFullAccess, delegatedFullAccessActive, delegatedFullAccessLabel, legacyDelegatedThreads,
  LEGACY_DELEGATED_LABEL, type DelegationSource,
} from "./delegated-full-access.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Mode = "ask" | "auto" | "full";
type Task = { threadId: string; approvalMode: Mode };
type Bot = { id: string; name: string; chief: boolean; tasks: Task[] };

function fixture(file?: string) {
  const dir = mkdtempSync(join(tmpdir(), "omb-delegated-full-"));
  dirs.push(dir);
  const path = file ?? join(dir, "delegated-full-access.json");
  const chief: Bot = { id: "chief", name: "Clive", chief: true, tasks: [{ threadId: "chief-main", approvalMode: "full" }] };
  const ada: Bot = { id: "ada", name: "Ada", chief: false, tasks: [{ threadId: "pair", approvalMode: "ask" }] };
  const bots = [chief, ada];
  const chips: Record<string, string[]> = {};
  const delegated = new DelegatedFullAccess(path);
  const saved = (botId: string, threadId: string) =>
    bots.find(bot => bot.id === botId)?.tasks.find(task => task.threadId === threadId)?.approvalMode;
  const passesOn = (source: DelegationSource, target: Bot) => {
    const from = bots.find(bot => bot.id === source.botId);
    return Boolean(from) && delegationInheritsFullAccess({
      senderIsChief: from!.chief,
      senderHasFullAccess: saved(from!.id, source.threadId) === "full",
      sameBot: from!.id === target.id,
      recipientDriverKind: "claudeAgent",
    });
  };
  /** The level one turn (or one permission answer) in a thread runs at. */
  const turnMode = (bot: Bot, threadId: string): Mode =>
    delegatedFullAccessActive(threadId, {
      source: id => delegated.source(id),
      stillGrants: source => passesOn(source, bot),
    }) ? "full" : saved(bot.id, threadId) ?? "ask";
  const delegate = (from: Bot, fromThreadId: string, target: Bot, threadId: string) => {
    const source = { botId: from.id, threadId: fromThreadId };
    if (!passesOn(source, target)) return delegated.clear(threadId);
    if (delegated.record(threadId, source)) (chips[threadId] ??= []).push(delegatedFullAccessLabel(from.name));
  };
  return { path, chief, ada, bots, chips, delegated, saved, turnMode, delegate };
}

describe("delegated Full access", () => {
  it("runs the recipient's turn Full while the Chief has Full access, without saving it", () => {
    const f = fixture();
    f.delegate(f.chief, "chief-main", f.ada, "pair");
    expect(f.turnMode(f.ada, "pair")).toBe("full");
    expect(f.saved("ada", "pair")).toBe("ask");
    expect(f.chips.pair).toEqual(["Full access from Clive, a Chief of Staff, for as long as Clive has it"]);
  });

  it("stops at the next turn in the same pair thread once the Chief drops to Ask", () => {
    const f = fixture();
    f.delegate(f.chief, "chief-main", f.ada, "pair");
    f.chief.tasks[0].approvalMode = "ask";
    expect(f.turnMode(f.ada, "pair")).toBe("ask");
    // A delegation made while the Chief is at Ask passes nothing on either.
    f.delegate(f.chief, "chief-main", f.ada, "pair");
    expect(f.delegated.source("pair")).toBeUndefined();
    expect(f.turnMode(f.ada, "pair")).toBe("ask");
  });

  it("is Full again for a new delegation after the Chief gets Full access back", () => {
    const f = fixture();
    f.delegate(f.chief, "chief-main", f.ada, "pair");
    f.chief.tasks[0].approvalMode = "auto";
    f.delegate(f.chief, "chief-main", f.ada, "pair");
    expect(f.turnMode(f.ada, "pair")).toBe("ask");
    f.chief.tasks[0].approvalMode = "full";
    f.delegate(f.chief, "chief-main", f.ada, "pair");
    expect(f.turnMode(f.ada, "pair")).toBe("full");
    expect(f.chips.pair).toHaveLength(2);
  });

  it("puts a thread an older build saved as delegated Full back to Ask when the delegator no longer has it", () => {
    const f = fixture();
    f.chief.tasks[0].approvalMode = "ask";
    f.ada.tasks[0].approvalMode = "full";
    const messages: Record<string, Array<{ kind: string; tool: { name: string } }>> = {
      pair: [{ kind: "activity", tool: { name: `${LEGACY_DELEGATED_LABEL}Clive, a Chief of Staff with GOD MODE` } }],
    };
    const stale = f.delegated.reconcile(f.bots, id => messages[id] ?? []);
    expect(stale).toEqual([{ botId: "ada", threadId: "pair" }]);
    for (const item of stale) f.ada.tasks.find(task => task.threadId === item.threadId)!.approvalMode = "ask";
    expect(f.turnMode(f.ada, "pair")).toBe("ask");
    // The sweep runs once: a Full the person sets on that thread later is theirs.
    f.ada.tasks[0].approvalMode = "full";
    expect(new DelegatedFullAccess(f.path).reconcile(f.bots, id => messages[id] ?? [])).toEqual([]);
    expect(f.turnMode(f.ada, "pair")).toBe("full");
  });

  it("leaves a bot the person set to Full at Full", () => {
    const f = fixture();
    f.ada.tasks = [{ threadId: "pair", approvalMode: "full" }, { threadId: "ada-main", approvalMode: "full" }];
    f.chief.tasks[0].approvalMode = "ask";
    const messages = { pair: [{ kind: "activity", tool: { name: `${LEGACY_DELEGATED_LABEL}Clive, a Chief of Staff with GOD MODE` } }] };
    expect(legacyDelegatedThreads(f.bots, id => messages[id as "pair"] ?? [])).toEqual([]);
    // No delegation, and one from an Ask Chief, both leave the person's choice alone.
    expect(f.turnMode(f.ada, "ada-main")).toBe("full");
    f.delegate(f.chief, "chief-main", f.ada, "pair");
    expect(f.turnMode(f.ada, "pair")).toBe("full");
    expect(f.saved("ada", "pair")).toBe("full");
    // A thread the person set to Full with no delegation line is never swept.
    const solo = fixture();
    solo.ada.tasks[0].approvalMode = "full";
    expect(solo.delegated.reconcile(solo.bots, () => [])).toEqual([]);
  });

  it("never lets an ordinary bot, the same bot, or a missing source pass Full on", () => {
    const f = fixture();
    f.chief.chief = false;
    f.delegate(f.chief, "chief-main", f.ada, "pair");
    expect(f.turnMode(f.ada, "pair")).toBe("ask");
    f.chief.chief = true;
    f.delegate(f.chief, "chief-main", f.ada, "pair");
    f.bots.splice(f.bots.indexOf(f.chief), 1);
    expect(f.turnMode(f.ada, "pair")).toBe("ask");
    expect(delegatedFullAccessActive("pair", { source: () => undefined, stillGrants: () => true })).toBe(false);
  });

  it("keeps the source across a restart, drops it with its thread, and grants nothing from a damaged file", () => {
    const f = fixture();
    f.delegate(f.chief, "chief-main", f.ada, "pair");
    const reloaded = new DelegatedFullAccess(f.path);
    expect(reloaded.source("pair")).toEqual({ botId: "chief", threadId: "chief-main" });
    expect(JSON.parse(readFileSync(f.path, "utf8")).sources.pair).toEqual({ botId: "chief", threadId: "chief-main" });
    f.ada.tasks = [];
    reloaded.reconcile(f.bots, () => []);
    expect(new DelegatedFullAccess(f.path).source("pair")).toBeUndefined();
    writeFileSync(f.path, "{not json");
    expect(existsSync(f.path)).toBe(true);
    expect(new DelegatedFullAccess(f.path).source("pair")).toBeUndefined();
  });
});
