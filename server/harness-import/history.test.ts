import * as fs from "node:fs";
import { rmSync } from "node:fs";
import { relative, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { extensionForFileMime } from "../attachments.ts";
import type { BotRecord } from "../store.ts";
import { convertForApp, GROKBOT_PACKAGE_ID, grokSourceRef, parseSelection, type BotLike } from "./apply.ts";
import {
  allocateFiles,
  applyHistory,
  HISTORY_FILE_TYPES,
  HISTORY_PROJECT,
  historyReader,
  locateFile,
  planBotHistory,
  previewHistory,
  readTranscript,
  renderThread,
  type HistoryFile,
  type PlanContext,
} from "./history.ts";
import { createSecretReferencer } from "./secrets.ts";
import type { ReaderFs } from "./source-reader.ts";
import { CANARY, fakeHistoryDeps, HISTORY, IDS, makeGrokFixture } from "./test-fixtures.ts";

/** Recorded paths in one spelling, so the allowlists read the same on Windows. */
const posixPath = (path: string) => path.split(sep).join("/");

const cleanup: string[] = [];
afterEach(() => {
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const fixture = () => {
  const root = makeGrokFixture();
  cleanup.push(root);
  return root;
};

function context(root: string, owner: string, extra: Partial<PlanContext> = {}): PlanContext {
  const reader = historyReader(root);
  return { timeZone: "America/New_York", referencer: createSecretReferencer(), locate: (ref) => locateFile(reader, owner, ref), ...extra };
}
function planFor(root: string, owner: string, extra: Partial<PlanContext> = {}) {
  const read = readTranscript(historyReader(root), owner);
  if (!read.ok) throw new Error(`fixture store unreadable: ${read.reason}`);
  return planBotHistory(owner, read.entries, context(root, owner, extra));
}

const imported = (id: string, name: string, sourceId: string): BotLike => ({
  id,
  name,
  installedPackage: { id: GROKBOT_PACKAGE_ID, name: "Grok Bot Fleet", release: "1", requiredApps: [], sourceRef: grokSourceRef(sourceId) } as unknown as BotRecord["installedPackage"],
});
const importedBots = () => [imported("bot-chief", "Chibi", IDS.chief), imported("bot-eng", "Engineering", IDS.engineering)];

describe("history planner", () => {
  it("splits the person's conversation by Eastern day and bot-to-bot talk by peer, in seq order", () => {
    const plan = planFor(fixture(), IDS.chief);
    expect(plan.threads.map((thread) => thread.title)).toEqual(HISTORY.chiefThreads);
    expect(plan.messages).toBe(HISTORY.chiefMessages);
    const [day1, day2, peer] = plan.threads;
    // c14 is stamped before c11 but was written after it; 23:30 Eastern stays on the first day.
    expect(day1!.messages.map((message) => message.id)).toEqual(
      ["grok-c1", "grok-c2", "grok-c4", "grok-c7", "grok-c8", "grok-c9", "grok-c11", "grok-c14", "grok-c17"],
    );
    expect(day2!.messages.map((message) => message.id)).toEqual(["grok-c18", "grok-c19", "grok-c20"]);
    expect(peer!.messages.map((message) => [message.id, message.role, message.peer?.name])).toEqual([
      ["grok-c12-to-engineering", "bot", undefined],
      ["grok-c13-from-engineering", "user", "Engineering"],
    ]);
    expect(day1!.key).toBe("day:2026-09-01:1");
    expect(peer!.key).toBe(`peer:${IDS.engineering}:1`);
  });

  it("skips spend, feedback, event and streaming rows", () => {
    const ids = planFor(fixture(), IDS.chief).threads.flatMap((thread) => thread.messages.map((message) => message.id));
    for (const skipped of ["grok-c3_spend", "grok-c10", "grok-c15", "grok-c16", "grok-c5", "grok-c6"]) expect(ids).not.toContain(skipped);
    expect(ids.every((id) => /^[\w-]+$/.test(id))).toBe(true);
  });

  it("turns interactive cards into one inert line each", () => {
    const byId = new Map(planFor(fixture(), IDS.chief).threads.flatMap((thread) => thread.messages).map((message) => [message.id, message]));
    expect(byId.get("grok-c8")!.body).toBe("[Question: Send the deck now?] Answer: Yes, send it");
    expect(byId.get("grok-c9")!.body).toBe("[Approval: approved] Run the deploy script");
    expect(byId.get("grok-c19")!.body).toBe("[Cursor agent: Fix the build]");
    for (const id of ["grok-c8", "grok-c9", "grok-c19"]) expect(byId.get(id)!.body.split("\n")).toHaveLength(1);
  });

  it("replaces a credential with an env var name", () => {
    const plan = planFor(fixture(), IDS.chief);
    const message = plan.threads.flatMap((thread) => thread.messages).find((candidate) => candidate.id === "grok-c11")!;
    expect(message.body).not.toContain(HISTORY.secret);
    expect(message.body).toMatch(/^Deploy with \$\{[A-Z_]+\} please\.$/);
    expect(plan.secretRefs).toEqual([expect.objectContaining({ type: "anthropic-key" })]);
    expect(JSON.stringify(plan)).not.toContain(HISTORY.secret);
  });

  it("links uploads to their message and finds files in the sending bot's folder", () => {
    const messages = planFor(fixture(), IDS.chief).threads.flatMap((thread) => thread.messages);
    const brief = messages.find((message) => message.id === "grok-c4")!;
    expect(brief.files.map((file) => [file.name, file.image, file.mime])).toEqual([["brief.png", true, "image/png"], ["archive.zip", false, null]]);
    const chart = messages.find((message) => message.id === "grok-c20")!.files[0]!;
    expect(chart.sourcePath).toBe(`agent-data/agents/${IDS.engineering}/attachments/${HISTORY.files.chart}`);
  });

  it("splits a thread that would be too long into parts", () => {
    const plan = planFor(fixture(), IDS.chief, { maxThreadMessages: 4 });
    expect(plan.threads.map((thread) => thread.title)).toEqual([
      "Grok Bot: 2026-09-01 (part 1)", "Grok Bot: 2026-09-01 (part 2)", "Grok Bot: 2026-09-01 (part 3)",
      "Grok Bot: 2026-09-02", "Grok Bot: with Engineering",
    ]);
    expect(plan.threads.map((thread) => thread.messages.length)).toEqual([4, 4, 1, 3, 2]);
  });
});

describe("history rendering", () => {
  it("chains messages, maps peers and turns files into tags, links or a plain line", () => {
    const plan = planFor(fixture(), IDS.chief);
    const saved = new Map(plan.files.filter((file) => file.mime).map((file) => [file.key, { path: `/att/${file.key}`, mime: file.mime! }]));
    const day1 = renderThread(plan.threads[0]!, saved, () => undefined);
    expect(day1.messages.map((message) => message.parentId)).toEqual([null, ...day1.messages.slice(0, -1).map((message) => message.id)]);
    expect(day1.activeLeafId).toBe("grok-c17");
    const brief = day1.messages.find((message) => message.id === "grok-c4")!;
    expect(brief.text).toBe([
      "Here is the brief.",
      `<attached-image path="/att/${HISTORY.files.png}" name="brief.png" />`,
      `[file not imported: archive.zip, ${HISTORY.bytes.zip} B]`,
    ].join("\n\n"));
    expect(day1.messages.find((message) => message.id === "grok-c7")!.text).toBe(`[notes.md](</att/${HISTORY.files.md}>)`);
    const chart = renderThread(plan.threads[1]!, saved, () => undefined).messages.find((message) => message.id === "grok-c20")!;
    expect(chart.attachments).toEqual([{ kind: "image", path: `/att/${HISTORY.files.chart}`, mime: "image/png" }]);

    const mapped = renderThread(plan.threads[2]!, saved, (id) => (id === IDS.engineering ? "bot-eng" : undefined)).messages;
    expect(mapped[1]).toMatchObject({ role: "user", text: "Reviewed. It looks good.", peerAsk: { botId: "bot-eng", name: "Engineering" } });
    const unmapped = renderThread(plan.threads[2]!, saved, () => undefined).messages;
    expect(unmapped[1]!.peerAsk).toBeUndefined();
    expect(unmapped[1]!.text).toBe("Engineering:\nReviewed. It looks good.");
  });
});

describe("history file budget", () => {
  const file = (key: string, bytes: number, at: number, image: boolean, mime: string | null = image ? "image/png" : "application/pdf"): HistoryFile =>
    ({ key, name: key, bytes, at, image, mime, sourcePath: `agent-data/agents/${IDS.chief}/attachments/${key}` });

  it("copies images first, newest first, then documents, until the budget is spent", () => {
    const files = [
      file("old-image", 40, 1, true),
      file("new-image", 40, 3, true),
      file("new-doc", 30, 4, false),
      file("old-doc", 10, 2, false),
      file("page.html", 5, 5, false, null),
      { ...file("gone.png", 0, 6, true), sourcePath: null },
    ];
    const allocation = allocateFiles(files, 90, () => false);
    expect([...allocation.copy]).toEqual(["new-image", "old-image", "old-doc"]);
    expect([...allocation.tooLarge]).toEqual(["new-doc"]);
    expect([...allocation.unsupported]).toEqual(["page.html"]);
    expect([...allocation.missing]).toEqual(["gone.png"]);
    expect(allocation.copyBytes).toBe(90);
  });

  it("counts a file already in Atomic as free", () => {
    const allocation = allocateFiles([file("a", 50, 2, true), file("b", 50, 1, true)], 50, (candidate) => candidate.key === "a");
    expect([...allocation.copy]).toEqual(["a", "b"]);
    expect(allocation.copyBytes).toBe(50);
  });

  it("maps every document extension to a type the attachment store accepts", () => {
    for (const [extension, mime] of Object.entries(HISTORY_FILE_TYPES)) expect(extensionForFileMime(mime), extension).not.toBe(".bin");
  });
});

describe("history reader", () => {
  it("refuses files beside the allowlisted ones", () => {
    const reader = historyReader(fixture());
    for (const path of [
      `agent-data/agents/${IDS.chief}/conversation-blobs.db`,
      `agent-data/agents/${IDS.chief}/attachments/file.md`,
      `agent-data/agents/${IDS.chief}/assets/image.md`,
      `agent-data/agents/${IDS.chief}/profile.json`,
    ]) expect(() => reader.stat(path)).toThrow(/allowlist/);
  });

  it("opens no conversation store for a preview that did not ask for history", () => {
    const root = fixture();
    const paths: string[] = [];
    const recorder: ReaderFs = {
      lstatSync: ((path: fs.PathLike, ...rest: unknown[]) => (paths.push(String(path)), (fs.lstatSync as (...args: unknown[]) => unknown)(path, ...rest))) as typeof fs.lstatSync,
      readdirSync: ((path: fs.PathLike, ...rest: unknown[]) => (paths.push(`list:${String(path)}`), (fs.readdirSync as (...args: unknown[]) => unknown)(path, ...rest))) as typeof fs.readdirSync,
      readFileSync: ((path: fs.PathLike, ...rest: unknown[]) => (paths.push(`read:${String(path)}`), (fs.readFileSync as (...args: unknown[]) => unknown)(path, ...rest))) as typeof fs.readFileSync,
      realpathSync: fs.realpathSync,
    };
    const { deps } = fakeHistoryDeps();
    const preview = previewHistory(root, convertForApp(root), { ...deps, bots: () => [] }, { requested: false, fs: recorder });
    expect(preview.requested).toBe(false);
    expect(preview.bots).toEqual([]);
    expect(preview.available).toBeGreaterThanOrEqual(2);
    expect(paths.filter((path) => path.startsWith("read:") || path.startsWith("list:"))).toEqual([]);
    expect(paths.map((path) => posixPath(relative(root, path))).every((path) => /\/store\.db$|^agent-data(\/agents(\/[0-9a-f-]{36})?)?$/.test(path))).toBe(true);
  });

  it("previews counts per bot and marks a store it cannot read", () => {
    const root = fixture();
    const { deps } = fakeHistoryDeps();
    const preview = previewHistory(root, convertForApp(root), { ...deps, bots: importedBots }, { requested: true });
    const chief = preview.bots.find((bot) => bot.name === "Chibi")!;
    expect(chief).toMatchObject({ threads: 3, messages: HISTORY.chiefMessages, alreadyImported: 0, unreadable: false });
    expect(chief.files).toMatchObject({ copied: 3, skipped: 1, skippedBytes: HISTORY.bytes.zip });
    expect(preview.bots.find((bot) => bot.name === "Research")).toMatchObject({ unreadable: true, threads: 0 });
    expect(JSON.stringify(preview)).not.toContain(CANARY);
    expect(JSON.stringify(preview)).not.toContain(HISTORY.secret);
  });
});

describe("history selection", () => {
  it("is off unless asked, and may be the only thing chosen", () => {
    expect(parseSelection({ selection: { bots: ["a"] } })).toEqual({ ok: true, selection: { bots: ["a"], skills: [], routines: [] } });
    expect(parseSelection({ selection: { history: true } })).toMatchObject({ ok: true, selection: { history: true } });
    expect(parseSelection({ selection: { history: false } })).toMatchObject({ ok: false });
    expect(parseSelection({ selection: { bots: ["a"], history: "yes" } })).toMatchObject({ ok: false, error: "history must be true or false." });
  });
});

describe("history apply", () => {
  const run = (root: string, deps: ReturnType<typeof fakeHistoryDeps>["deps"], budget?: number) =>
    applyHistory(root, convertForApp(root), { ...deps, bots: importedBots }, budget === undefined ? {} : { budget });

  it("imports archived threads into one project per bot, with peers and files mapped", async () => {
    const root = fixture();
    const { deps, state } = fakeHistoryDeps();
    const result = await run(root, deps);
    expect(result).toMatchObject({ threads: 5, messages: HISTORY.chiefMessages + HISTORY.engineeringMessages, alreadyImported: 0 });
    expect(result.files).toMatchObject({ copied: 3, unsupported: 1, tooLarge: 0, missing: 0 });
    expect(result.botIds.sort()).toEqual(["bot-chief", "bot-eng"]);
    expect(result.unreadable).toEqual([]);
    const threads = [...state.threads.values()];
    expect(threads.every((thread) => thread.archived)).toBe(true);
    expect(threads.filter((thread) => thread.botId === "bot-chief").map((thread) => thread.title).sort()).toEqual([...HISTORY.chiefThreads].sort());
    expect(threads.filter((thread) => thread.botId === "bot-eng").map((thread) => thread.title).sort()).toEqual([...HISTORY.engineeringThreads].sort());
    expect(state.projects.get("bot-chief")).toEqual([{ id: expect.any(String), name: HISTORY_PROJECT }]);
    const engPeer = threads.find((thread) => thread.botId === "bot-eng" && thread.title.includes("with"))!;
    expect(engPeer.messages[0]).toMatchObject({ role: "user", peerAsk: { botId: "bot-chief", name: "Chief of Staff" } });
    expect(JSON.stringify([...state.threads.values()])).not.toContain(HISTORY.secret);
    expect(state.files.size).toBe(3);
  });

  it("adds nothing on a re-run, and brings back only a thread the person deleted", async () => {
    const root = fixture();
    const { deps, state } = fakeHistoryDeps();
    await run(root, deps);
    const files = state.files.size;
    const again = await run(root, deps);
    expect(again).toMatchObject({ threads: 0, messages: 0, alreadyImported: 5 });
    expect(state.threads.size).toBe(5);
    expect(state.files.size).toBe(files);

    const [deletedId] = [...state.threads.entries()].find(([, thread]) => thread.title === "Grok Bot: 2026-09-02")!;
    state.threads.delete(deletedId);
    const refill = await run(root, deps);
    expect(refill).toMatchObject({ threads: 1, alreadyImported: 4 });
    expect([...state.threads.values()].filter((thread) => thread.title === "Grok Bot: 2026-09-02")).toHaveLength(1);
  });

  it("removes every thread, project and file it made when a step fails", async () => {
    const root = fixture();
    const { deps, state } = fakeHistoryDeps({ failOnThread: 3 });
    await expect(run(root, deps)).rejects.toThrow(/disk full/);
    expect(state.threads.size).toBe(0);
    expect([...state.projects.values()].flat()).toEqual([]);
    expect(state.files.size).toBe(0);
  });

  it("lists files that do not fit the budget in the thread instead", async () => {
    const root = fixture();
    const { deps, state } = fakeHistoryDeps();
    const result = await run(root, deps, 0);
    expect(result.files).toMatchObject({ copied: 0, tooLarge: 3, unsupported: 1 });
    expect(state.files.size).toBe(0);
    const text = JSON.stringify([...state.threads.values()].map((thread) => thread.messages));
    expect(text).toContain(`[file not imported: brief.png, ${HISTORY.bytes.png} B]`);
    expect(text).toContain(`[file not imported: notes.md, ${HISTORY.bytes.md} B]`);
  });
});
