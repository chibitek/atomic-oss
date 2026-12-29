// PAW sync with Nexus, against an in-test stand-in that follows the paw_pull
// and paw_push contract (chibitek/nexus src/paw/service.ts). Fictional
// people and temp folders only.
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { pullSharedLayers, syncPersonalLayer, type NexusMeState, type PawNexusClient } from "./nexus-sync.ts";
import { serializeManifest } from "./manifest.ts";
import { PawService } from "./service.ts";
import { scanPersonalFiles } from "./personal-scan.ts";
import { NexusSource } from "./sync.ts";
import { readText, writeRaw } from "./workspace.ts";

const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
interface Row { layer: string; content: string; sha256: string; version: number; deleted: boolean }

class FakeNexus implements PawNexusClient {
  rows = new Map<string, Row>();
  pushed: string[] = [];
  bodiesPerPull = 200;
  refuse = new Set<string>();

  seed(path: string, content: string) {
    this.rows.set(path, { layer: path.startsWith("me/") ? "me" : path.startsWith("departments/") ? "department" : path.startsWith("org/") || !path.includes("/") ? "org" : "bot", content, sha256: sha(content), version: 1, deleted: false });
  }

  async call(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const view = (path: string, row: Row, body: boolean) => ({ path, layer: row.layer, sha256: row.sha256, version: row.version, deleted: row.deleted, ...(body ? { content: row.content } : {}) });
    if (tool === "paw_pull") {
      const have = (args.have ?? {}) as Record<string, string>;
      const files = [];
      let bodies = 0;
      let pending = 0;
      for (const [path, row] of [...this.rows].sort(([a], [b]) => a.localeCompare(b))) {
        const changed = !row.deleted && have[path] !== row.sha256;
        if (changed && bodies >= this.bodiesPerPull) { pending++; continue; }
        if (changed) bodies++;
        files.push(view(path, row, changed));
      }
      return { success: true, files, pending };
    }
    const results = (args.files as Array<{ path: string; content?: string; delete?: boolean; base_version?: number }>).map((item) => {
      this.pushed.push(item.path);
      if (this.refuse.has(item.path)) return { path: item.path, status: "refused", reason: "file looks like it holds a password or key" };
      const deleted = item.delete === true;
      const content = deleted ? "" : item.content!;
      const row = this.rows.get(item.path);
      if (!row) {
        if (deleted) return { path: item.path, status: "unchanged" };
        this.seed(item.path, content);
        return { path: item.path, status: "saved", file: view(item.path, this.rows.get(item.path)!, false) };
      }
      if (row.deleted === deleted && (deleted || row.sha256 === sha(content))) return { path: item.path, status: "unchanged", file: view(item.path, row, false) };
      if ((item.base_version ?? 0) !== row.version) return { path: item.path, status: "conflict", file: view(item.path, row, !row.deleted) };
      Object.assign(row, { content, sha256: sha(content), version: row.version + 1, deleted });
      return { path: item.path, status: "saved", file: view(item.path, row, false) };
    });
    return { success: true, results };
  }
}

const folders: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

/** One computer: its PAW folder and what it last agreed with Nexus on. */
function computer(nexus: FakeNexus) {
  const root = mkdtempSync(join(tmpdir(), "paw-nexus-"));
  folders.push(root);
  let known: NexusMeState = {};
  return {
    root,
    write: (path: string, body: string) => writeRaw(root, path, body),
    read: (path: string) => readText(root, path),
    remove: (path: string) => rmSync(join(root, ...path.split("/")), { force: true }),
    async sync() {
      const result = await syncPersonalLayer({ root, client: nexus, local: await scanPersonalFiles(root), known, isPlaceholder: (body) => body.includes("(not filled in yet)") });
      known = result.known;
      return result;
    },
  };
}

describe("the person's layer, two-way", () => {
  it("sends what is only here, and a second computer receives it over its unfilled template", async () => {
    const nexus = new FakeNexus();
    const mac = computer(nexus);
    mac.write("me/about-me.md", "I run the service desk.");
    mac.write("me/personal/diary.md", "private");
    expect(await mac.sync()).toMatchObject({ pushed: 1, pulled: 0, conflicts: [], refused: [] });
    expect([...nexus.rows.keys()]).toEqual(["me/about-me.md"]);

    const laptop = computer(nexus);
    laptop.write("me/about-me.md", "# About me\n(not filled in yet)");
    expect(await laptop.sync()).toMatchObject({ pushed: 0, pulled: 1, conflicts: [] });
    expect(laptop.read("me/about-me.md")).toBe("I run the service desk.");
    expect(existsSync(join(laptop.root, "me", "about-me.local-copy.md"))).toBe(false);

    // nothing changed anywhere: a repeat sync moves nothing
    nexus.pushed = [];
    expect(await mac.sync()).toMatchObject({ pushed: 0, pulled: 0, removed: 0 });
    expect(nexus.pushed).toEqual([]);
  });

  it("carries an edit and a deletion from one computer to the other", async () => {
    const nexus = new FakeNexus();
    const mac = computer(nexus);
    const laptop = computer(nexus);
    mac.write("me/about-me.md", "v1");
    mac.write("me/projects/old.md", "old");
    await mac.sync();
    await laptop.sync();

    mac.write("me/about-me.md", "v2");
    mac.remove("me/projects/old.md");
    expect(await mac.sync()).toMatchObject({ pushed: 2 });
    expect(await laptop.sync()).toMatchObject({ pulled: 1, removed: 1, pushed: 0 });
    expect(laptop.read("me/about-me.md")).toBe("v2");
    expect(laptop.read("me/projects/old.md")).toBeNull();
    // the deletion does not bounce back
    expect(await mac.sync()).toMatchObject({ pushed: 0, pulled: 0, removed: 0 });
  });

  it("keeps both versions when a file changed on two computers", async () => {
    const nexus = new FakeNexus();
    const mac = computer(nexus);
    const laptop = computer(nexus);
    mac.write("me/about-me.md", "start");
    await mac.sync();
    await laptop.sync();

    mac.write("me/about-me.md", "from the mac");
    await mac.sync();
    laptop.write("me/about-me.md", "from the laptop");
    const result = await laptop.sync();
    expect(result.conflicts).toEqual(["me/about-me.md"]);
    expect(laptop.read("me/about-me.md")).toBe("from the laptop");
    expect(laptop.read("me/about-me.nexus-copy.md")).toBe("from the mac");
    expect(nexus.rows.get("me/about-me.md")!.content).toBe("from the laptop");

    await laptop.sync(); // sends the kept copy
    await mac.sync();
    expect(mac.read("me/about-me.md")).toBe("from the laptop");
    expect(mac.read("me/about-me.nexus-copy.md")).toBe("from the mac");
  });

  it("on a first sync Nexus wins, and text a person wrote here is kept beside it", async () => {
    const nexus = new FakeNexus();
    nexus.seed("me/about-me.md", "from Nexus");
    const laptop = computer(nexus);
    laptop.write("me/about-me.md", "written here before syncing");
    const result = await laptop.sync();
    expect(result.conflicts).toEqual(["me/about-me.md"]);
    expect(laptop.read("me/about-me.md")).toBe("from Nexus");
    expect(laptop.read("me/about-me.local-copy.md")).toBe("written here before syncing");
    expect(nexus.rows.get("me/about-me.md")!.content).toBe("from Nexus");
  });

  it("restores a file deleted here that changed in Nexus, and re-sends one deleted in Nexus that changed here", async () => {
    const nexus = new FakeNexus();
    const mac = computer(nexus);
    const laptop = computer(nexus);
    mac.write("me/a.md", "a1");
    mac.write("me/b.md", "b1");
    await mac.sync();
    await laptop.sync();

    mac.write("me/a.md", "a2");
    mac.remove("me/b.md");
    await mac.sync();
    laptop.remove("me/a.md");
    laptop.write("me/b.md", "b2");
    await laptop.sync();
    expect(laptop.read("me/a.md")).toBe("a2");
    expect(nexus.rows.get("me/b.md")).toMatchObject({ content: "b2", deleted: false });
  });

  it("reports a file Nexus will not take, and pulls a large workspace in batches", async () => {
    const nexus = new FakeNexus();
    nexus.refuse.add("me/keys.md");
    const mac = computer(nexus);
    mac.write("me/keys.md", "not really a key");
    expect((await mac.sync()).refused).toEqual(["me/keys.md: file looks like it holds a password or key"]);

    for (let i = 0; i < 5; i++) nexus.seed(`me/notes/${i}.md`, `note ${i}`);
    nexus.bodiesPerPull = 2;
    const laptop = computer(nexus);
    expect(await laptop.sync()).toMatchObject({ pulled: 5 });
    expect(laptop.read("me/notes/4.md")).toBe("note 4");
  });

  it("never writes a path that would leave the workspace", async () => {
    const nexus = new FakeNexus();
    nexus.seed("me/../../outside.md", "escape");
    nexus.seed("me/personal/diary.md", "should never be here");
    const laptop = computer(nexus);
    expect(await laptop.sync()).toMatchObject({ pulled: 0 });
    expect(laptop.read("me/personal/diary.md")).toBeNull();
  });
});

describe("the shared layers", () => {
  it("come from Nexus without the person's layer, and an empty Nexus is not a workspace", async () => {
    const nexus = new FakeNexus();
    expect(await pullSharedLayers(nexus, [])).toBeNull();
    nexus.seed("org/company.md", "We fix things.");
    expect(await pullSharedLayers(nexus, [])).toBeNull(); // no paw.yaml yet
    nexus.seed("paw.yaml", "version: 1");
    nexus.seed("departments/ops/CONTEXT.md", "Ops pack");
    nexus.seed("me/about-me.md", "mine");
    expect(await pullSharedLayers(nexus, ["ops"])).toEqual({
      files: { "paw.yaml": "version: 1", "org/company.md": "We fix things.", "departments/ops/CONTEXT.md": "Ops pack" },
    });
  });

  it("the Nexus source answers null when Nexus is not connected or fails", async () => {
    expect(await new NexusSource(() => null).pull([])).toBeNull();
    const broken: PawNexusClient = { call: async () => { throw new Error("waiting before trying Nexus again"); } };
    expect(await new NexusSource(() => broken).pull([])).toBeNull();
    const refused: PawNexusClient = { call: async () => ({ success: false, error: "no" }) };
    expect(await new NexusSource(() => refused).pull([])).toBeNull();
  });
});

describe("PawService.sync with Nexus as the source", () => {
  const service = (home: string, nexus: PawNexusClient | null) => new PawService({
    dataDir: join(home, ".atomic-app"), home, enabled: () => true, person: () => ({ name: "Dana", email: "dana@example.test" }), nexus: () => nexus,
  });

  it("pulls the shared layers, syncs the person's files both ways, and says so in one line", async () => {
    vi.stubEnv("ATOMIC_PAW_NEXUS", "1");
    const home = mkdtempSync(join(tmpdir(), "paw-nexus-home-"));
    folders.push(home);
    const nexus = new FakeNexus();
    const paw = service(home, nexus);
    await paw.ensure();
    const manifest = paw.manifest();
    const yaml = serializeManifest({ ...manifest, sync: { ...manifest.sync, source: "nexus" } });
    writeRaw(paw.root, "paw.yaml", yaml);
    nexus.seed("paw.yaml", yaml);
    nexus.seed("org/company.md", "We fix things.");
    nexus.seed("me/projects/from-another-computer.md", "notes");
    writeRaw(paw.root, "me/personal/diary.md", "private");

    const result = await paw.sync();
    expect(result).toMatchObject({ ok: true, source: "Nexus" });
    expect(result.message).toMatch(/Your own files: \d+ sent, 1 received\./);
    expect(readText(paw.root, "org/company.md")).toBe("We fix things.");
    expect(readText(paw.root, "me/projects/from-another-computer.md")).toBe("notes");
    expect([...nexus.rows.keys()].some((path) => path.startsWith("me/personal/"))).toBe(false);
    expect(paw.status().syncSource).toBe("Nexus");

    // a second service on the same folder remembers what was synced: nothing moves
    nexus.pushed = [];
    expect((await service(home, nexus).sync()).message).toMatch(/Your own files: 0 sent, 0 received\./);
    expect(nexus.pushed).toEqual([]);
  });

  it("keeps the copy on disk and says why when Nexus is not connected", async () => {
    vi.stubEnv("ATOMIC_PAW_NEXUS", "1");
    const home = mkdtempSync(join(tmpdir(), "paw-nexus-home-"));
    folders.push(home);
    const paw = service(home, null);
    await paw.ensure();
    const manifest = paw.manifest();
    writeRaw(paw.root, "paw.yaml", serializeManifest({ ...manifest, sync: { ...manifest.sync, source: "nexus" } }));
    const before = readText(paw.root, "org/company.md");
    const result = await paw.sync();
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/Nexus is not available\. The last copy keeps working\./);
    expect(readText(paw.root, "org/company.md")).toBe(before);
  });
});
