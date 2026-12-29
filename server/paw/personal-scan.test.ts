// The PAW sync's file scan: what it leaves out, what it remembers, and that it
// never holds the server up.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as changes from "./change-requests.ts";
import { scanPersonalFiles, type PersonalScanCache } from "./personal-scan.ts";
import { writeRaw } from "./workspace.ts";

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "paw-scan-")); });
afterEach(() => { vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }); });
const token = `ghp_${"a1B2".repeat(8)}`;

describe("scanPersonalFiles", () => {
  it("separates files that sync from held-back ones, and drops secrets and binaries", async () => {
    writeRaw(root, "me/about-me.md", "about");
    writeRaw(root, "developer/key.md", token);
    writeRaw(root, "developer/image.bin", "a\0b");
    writeRaw(root, "developer/big.md", "note ".repeat(60_000));
    writeRaw(root, "developer/app/dist/out.js", "built");
    const scan = await scanPersonalFiles(root);
    expect(Object.keys(scan.have).sort()).toEqual(["developer/app/dist/out.js", "developer/big.md", "me/about-me.md"]);
    expect(scan.bodies).toEqual({ "me/about-me.md": "about" });
    expect(scan.held).toEqual({ oversize: ["developer/big.md"], excluded: ["developer/app/dist/out.js"] });
  });

  it("scans an unchanged file once, and a changed one again", async () => {
    const cache: PersonalScanCache = new Map();
    writeRaw(root, "me/notes.md", "first");
    writeRaw(root, "developer/app/dist/out.js", "built");
    const scanned = vi.spyOn(changes, "looksLikeSecret");
    const first = await scanPersonalFiles(root, cache);
    const calls = scanned.mock.calls.length;
    expect(await scanPersonalFiles(root, cache)).toEqual(first);
    expect(scanned.mock.calls.length).toBe(calls);
    writeRaw(root, "me/notes.md", token);
    expect((await scanPersonalFiles(root, cache)).have).not.toHaveProperty(["me/notes.md"]);
    rmSync(join(root, "me/notes.md"));
    await scanPersonalFiles(root, cache);
    expect([...cache.keys()]).toEqual(["developer/app/dist/out.js"]);
  });

  it("lets other work run while it scans", async () => {
    for (let index = 0; index < 60; index++) writeRaw(root, `developer/log-${index}.md`, `note ${index} `.repeat(20_000));
    let turns = 0;
    let done = false;
    const tick = () => { turns++; if (!done) setImmediate(tick); };
    setImmediate(tick);
    await scanPersonalFiles(root);
    done = true;
    expect(turns).toBeGreaterThan(10);
  });
});
