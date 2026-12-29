// Byte-budgeted PAW pushes to Nexus, the 256 KB per-file guard, halving a
// batch Nexus calls too large, repo/build exclusions and per-batch
// checkpoints. The stand-in Nexus enforces the same caps as the hosted one:
// a 4,194,304-byte request body and 256 KB per file. Fictional files and
// temp folders only.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { syncPersonalLayer, type NexusMeState, type PawNexusClient } from "./nexus-sync.ts";
import { batchPushes, PUSH_BATCH, PUSH_BYTE_BUDGET } from "./push-batches.ts";
import { PawService } from "./service.ts";
import { scanPersonalFiles } from "./personal-scan.ts";
import { isRepoOrBuildPath, MAX_NEXUS_FILE_BYTES } from "./sync-held.ts";
import { readText } from "./workspace.ts";

const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const REQUEST_CAP = 4_194_304;
const TOO_LARGE = 'mcp-remote: Error POSTing to endpoint: {"jsonrpc":"2.0","error":{"code":-32000,"message":"Payload Too Large: Request body must not exceed 4194304 bytes"},"id":null}';

interface Item { path: string; content?: string; delete?: boolean; base_version?: number }

/** Nexus stand-in: nothing is stored until a pull, pushes are recorded with their request size. */
class CappedNexus implements PawNexusClient {
  rows = new Map<string, { content: string; version: number }>();
  requests: Array<{ files: number; bytes: number }> = [];
  saved: string[] = [];
  /** Pretend a proxy with a smaller cap, to force Payload Too Large on batches the budget allowed. */
  rejectOverBytes = REQUEST_CAP;
  /** Throw a plain failure on the Nth push call (1-based). */
  failOnCall = 0;
  calls = 0;

  async call(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (tool === "paw_pull") {
      const have = (args.have ?? {}) as Record<string, string>;
      const files = [...this.rows].map(([path, row]) => ({ path, layer: path.startsWith("me/") ? "me" : "bot", sha256: sha(row.content), version: row.version, deleted: false, ...(have[path] ? {} : { content: row.content }) }));
      return { success: true, files, pending: 0 };
    }
    this.calls++;
    const bytes = Buffer.byteLength(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }), "utf8");
    this.requests.push({ files: (args.files as Item[]).length, bytes });
    if (bytes > REQUEST_CAP) throw new Error(TOO_LARGE);
    if (bytes > this.rejectOverBytes) throw new Error(TOO_LARGE);
    if (this.calls === this.failOnCall) throw new Error("Nexus did not answer paw_push in time");
    const results = (args.files as Item[]).map((item) => {
      if (item.content !== undefined && Buffer.byteLength(item.content, "utf8") > MAX_NEXUS_FILE_BYTES) return { path: item.path, status: "refused", reason: "file is larger than 256 KB" };
      const row = this.rows.get(item.path);
      if (row && row.content === item.content) return { path: item.path, status: "unchanged", file: { path: item.path, layer: "bot", sha256: sha(row.content), version: row.version, deleted: false } };
      const version = (row?.version ?? 0) + 1;
      this.rows.set(item.path, { content: item.content ?? "", version });
      this.saved.push(item.path);
      return { path: item.path, status: "saved", file: { path: item.path, layer: "bot", sha256: sha(item.content ?? ""), version, deleted: false } };
    });
    return { success: true, results };
  }
}

const folders: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });
function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "paw-4mb-"));
  folders.push(root);
  return root;
}
function put(root: string, path: string, body: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), body);
}
/** Filler that does not look like a secret. */
const filler = (bytes: number, seed = "note ") => seed.repeat(Math.ceil(bytes / seed.length)).slice(0, bytes);

async function sync(root: string, nexus: PawNexusClient, known: NexusMeState = {}, onCheckpoint?: (known: NexusMeState) => void) {
  return syncPersonalLayer({ root, client: nexus, local: await scanPersonalFiles(root), known, onCheckpoint });
}

describe("batching paw_push by bytes", () => {
  it("cuts batches at the byte budget and at PUSH_BATCH files, small enough to be answered in time", () => {
    expect(PUSH_BATCH).toBeLessThanOrEqual(10);
    expect(PUSH_BYTE_BUDGET).toBeLessThanOrEqual(1024 * 1024);
    const big = Array.from({ length: 60 }, (_, i) => ({ path: "developer/n" + i + ".md", content: filler(100_000), base_version: 0 }));
    const batches = batchPushes(big);
    expect(batches.length).toBeGreaterThan(2);
    for (const batch of batches) {
      expect(batch.length).toBeLessThanOrEqual(PUSH_BATCH);
      expect(Buffer.byteLength(JSON.stringify({ files: batch }), "utf8")).toBeLessThanOrEqual(PUSH_BYTE_BUDGET);
    }
    expect(batches.flat()).toEqual(big);
    const small = Array.from({ length: 25 }, (_, i) => ({ path: "me/" + i + ".md", content: "x", base_version: 0 }));
    expect(batchPushes(small).map((batch) => batch.length)).toEqual([10, 10, 5]);
  });

  it("sends a workspace like the one that failed (batches of 6 MB and 10 MB) without any request over 4 MB", async () => {
    const root = tempRoot();
    for (let i = 0; i < 400; i++) put(root, "developer/log-" + String(i).padStart(3, "0") + ".md", filler(40_000, "session " + i + " "));
    const nexus = new CappedNexus();
    const result = await sync(root, nexus);
    expect(result.pushed).toBe(400);
    expect(nexus.saved.length).toBe(400);
    expect(nexus.requests.length).toBeGreaterThan(5);
    for (const request of nexus.requests) expect(request.bytes).toBeLessThanOrEqual(PUSH_BYTE_BUDGET + 200);
  });
});

describe("files over 256 KB", () => {
  it("are not sent, stay on disk, and are listed in the result", async () => {
    const root = tempRoot();
    put(root, "developer/bundle.md", filler(MAX_NEXUS_FILE_BYTES + 1));
    put(root, "developer/exact.md", filler(MAX_NEXUS_FILE_BYTES));
    put(root, "me/about-me.md", "hello");
    const nexus = new CappedNexus();
    const result = await sync(root, nexus);
    expect(result.skippedOversize).toEqual(["developer/bundle.md"]);
    expect(nexus.saved.sort()).toEqual(["developer/exact.md", "me/about-me.md"]);
    expect(readText(root, "developer/bundle.md")).toBe(filler(MAX_NEXUS_FILE_BYTES + 1));
  });

  it("counts UTF-8 bytes, not characters", async () => {
    const root = tempRoot();
    put(root, "me/accents.md", "é".repeat(MAX_NEXUS_FILE_BYTES / 2 + 1));
    const result = await sync(root, new CappedNexus());
    expect(result.skippedOversize).toEqual(["me/accents.md"]);
    expect(result.pushed).toBe(0);
  });

  it("a held-back file already in Nexus is not pulled over, deleted or re-sent", async () => {
    const root = tempRoot();
    put(root, "developer/bundle.md", filler(MAX_NEXUS_FILE_BYTES + 10, "local "));
    const nexus = new CappedNexus();
    nexus.rows.set("developer/bundle.md", { content: "remote text", version: 3 });
    const result = await sync(root, nexus, { "developer/bundle.md": { version: 3, sha256: "old" } });
    expect(readText(root, "developer/bundle.md")).toBe(filler(MAX_NEXUS_FILE_BYTES + 10, "local "));
    expect(nexus.rows.get("developer/bundle.md")!.content).toBe("remote text");
    expect(result.pulled + result.pushed + result.removed).toBe(0);
  });
});

describe("Payload Too Large from Nexus", () => {
  it("halves the batch and retries until it fits, keeping every file", async () => {
    const root = tempRoot();
    for (let i = 0; i < 40; i++) put(root, "me/notes/" + i + ".md", filler(20_000));
    const nexus = new CappedNexus();
    nexus.rejectOverBytes = 120_000;
    const result = await sync(root, nexus);
    expect(result.pushed).toBe(40);
    expect(new Set(nexus.saved).size).toBe(40);
    expect(nexus.requests.some((request) => request.bytes > 120_000)).toBe(true);
  });

  it("reports a single file Nexus still calls too large and carries on with the rest", async () => {
    const root = tempRoot();
    put(root, "me/a.md", filler(30_000));
    put(root, "me/b.md", "small");
    const nexus = new CappedNexus();
    nexus.rejectOverBytes = 10_000;
    const result = await sync(root, nexus);
    expect(result.skippedOversize).toEqual(["me/a.md"]);
    expect(nexus.saved).toEqual(["me/b.md"]);
  });

  it("does not hide other Nexus errors", async () => {
    const root = tempRoot();
    put(root, "me/a.md", "a");
    const nexus = new CappedNexus();
    nexus.failOnCall = 1;
    await expect(sync(root, nexus)).rejects.toThrow(/did not answer/);
  });
});

describe("repo checkouts and build output", () => {
  it("recognizes nested checkouts, package and build folders, lockfiles and backups", () => {
    const root = tempRoot();
    mkdirSync(join(root, "developer/engineering/repo/.git"), { recursive: true });
    for (const path of ["developer/engineering/repo/src/a.ts", "developer/x/node_modules/p/index.js", "developer/x/dist/app.js", "developer/x/build/a.js",
      "handoffs/vendor/lib.js", "developer/coverage/lcov.info", "developer/app/package-lock.json", "developer/app/pnpm-lock.yaml", "developer/app/yarn.lock",
      "me/notes.md.bak", "me/notes.md.backup"]) {
      expect(isRepoOrBuildPath(root, path), path).toBe(true);
    }
    for (const path of ["developer/engineering/notes.md", "me/about-me.md", "handoffs/2026/plan.md", "developer/build.md", "me/backup-plan.md"]) {
      expect(isRepoOrBuildPath(root, path), path).toBe(false);
    }
  });

  it("does not treat the PAW root itself as a checkout", () => {
    const root = tempRoot();
    mkdirSync(join(root, ".git"));
    expect(isRepoOrBuildPath(root, "me/about-me.md")).toBe(false);
  });

  it("leaves them on this computer and never sends them", async () => {
    const root = tempRoot();
    mkdirSync(join(root, "developer/engineering/checkout/.git"), { recursive: true });
    put(root, "developer/engineering/checkout/index.ts", "export {};");
    put(root, "developer/engineering/notes.md", "real notes");
    put(root, "developer/app/node_modules/pkg/readme.md", "pkg");
    put(root, "developer/app/pnpm-lock.yaml", "lockfileVersion: 9");
    put(root, "me/old.md.bak", "old");
    const nexus = new CappedNexus();
    const result = await sync(root, nexus);
    expect(nexus.saved).toEqual(["developer/engineering/notes.md"]);
    expect(result.skippedExcluded.sort()).toEqual(["developer/app/node_modules/pkg/readme.md", "developer/app/pnpm-lock.yaml", "developer/engineering/checkout/index.ts", "me/old.md.bak"]);
    expect(existsSync(join(root, "developer/engineering/checkout/index.ts"))).toBe(true);
  });
});

describe("checkpoints", () => {
  it("reports progress after every saved batch", async () => {
    const root = tempRoot();
    for (let i = 0; i < 30; i++) put(root, "developer/n" + i + ".md", filler(150_000));
    const nexus = new CappedNexus();
    const sizes: number[] = [];
    await sync(root, nexus, {}, (known) => sizes.push(Object.keys(known).length));
    expect(sizes.length).toBe(nexus.requests.length);
    expect(sizes.length).toBeGreaterThan(1);
    expect(sizes).toEqual([...sizes].sort((a, b) => a - b));
    expect(sizes[sizes.length - 1]).toBe(30);
  });

  it("keeps the batches saved before a later batch fails, across a restart", async () => {
    vi.stubEnv("ATOMIC_PAW_NEXUS", "1");
    const home = tempRoot();
    const nexus = new CappedNexus();
    const service = () => new PawService({
      dataDir: join(home, ".atomic-app"), home, enabled: () => true, person: () => ({ name: "Dana", email: "dana@example.test" }), nexus: () => nexus,
    });
    const paw = service();
    await paw.ensure();
    const yaml = readText(paw.root, "paw.yaml")!.replace(/^(sync:\s*\n(?:\s+.*\n)*?\s+source:\s*)\S+/m, "$1nexus");
    writeFileSync(join(paw.root, "paw.yaml"), yaml.includes("source: nexus") ? yaml : readText(paw.root, "paw.yaml")!);
    for (let i = 0; i < 30; i++) put(paw.root, "developer/n" + String(i).padStart(2, "0") + ".md", filler(150_000));
    nexus.failOnCall = 2;
    const failed = await paw.sync();
    expect(failed.message).toMatch(/Your own files were not synced/);
    const state = JSON.parse(readFileSync(join(home, ".atomic-app", "paw", "state.json"), "utf8")) as { nexusMe?: NexusMeState };
    const kept = Object.keys(state.nexusMe ?? {}).filter((path) => path.startsWith("developer/n"));
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(30);

    nexus.failOnCall = 0;
    nexus.saved = [];
    await service().sync();
    // files already saved are not sent again as new files
    expect(nexus.saved.filter((path) => kept.includes(path))).toEqual([]);
    expect(new Set([...nexus.rows.keys()].filter((path) => path.startsWith("developer/n"))).size).toBe(30);
  });
});
