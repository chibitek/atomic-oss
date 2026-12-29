import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openMessageFile } from "./message-file.ts";
import { SharedDeliverables, sharedDeliverablesOwner, sharedDeliverableAccess } from "./shared-deliverables.ts";
import { Store } from "./store.ts";
import type { RequestAuth } from "./request-auth.ts";

const homes: string[] = [];
function fixture() {
  const home = mkdtempSync(join(tmpdir(), "shared-deliverables-"));
  homes.push(home);
  const data = join(home, ".atomic-app");
  const reports = join(home, "workspace", "Reports");
  const atomic = join(home, "workspace", "Atomic");
  const personal = join(home, "workspace", "PAW", "me", "personal");
  const conversation = join(data, "task-workspaces", "avery", "thread");
  for (const path of [data, reports, atomic, personal, conversation]) mkdirSync(path, { recursive: true });
  const settings = new SharedDeliverables(data, home);
  const access = { sharedRoots: settings.current(), blockedRoots: [personal], sharedBlockedRoots: [data, personal], sharedRootBoundaries: [join(home, "workspace")] };
  return { home, data, reports, atomic, personal, conversation, settings, access };
}
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });

describe("shared deliverable file boundary", () => {
  it("opens one original from both default roots without changing conversation roots", async () => {
    const f = fixture();
    for (const folder of [f.reports, f.atomic]) {
      const path = join(folder, "report.html");
      writeFileSync(path, "<p>Avery's report</p>");
      const opened = await openMessageFile(path, [f.conversation], f.access);
      try { expect(await opened.handle.readFile("utf8")).toBe("<p>Avery's report</p>"); }
      finally { await opened.handle.close(); }
    }
    await expect(openMessageFile("report.html", [f.conversation], f.access)).rejects.toMatchObject({ status: 404 });
  });

  it("refuses traversal, symlink escape, prefix siblings and arbitrary host files", async () => {
    const f = fixture();
    const outside = join(f.home, "outside.html");
    writeFileSync(outside, "private");
    const sibling = join(f.home, "workspace", "Reports-other");
    mkdirSync(sibling); writeFileSync(join(sibling, "file.html"), "private");
    symlinkSync(outside, join(f.reports, "escape.html"));
    for (const path of [outside, f.reports + "/../../outside.html", join(f.reports, "escape.html"), join(sibling, "file.html")]) {
      await expect(openMessageFile(path, [f.conversation], f.access)).rejects.toMatchObject({ status: 403 });
    }
  });

  it("denies private paths even through a listed parent, alias, or broad conversation cwd", async () => {
    const f = fixture();
    const privateFile = join(f.personal, "note.txt");
    writeFileSync(privateFile, "private");
    symlinkSync(f.personal, join(f.atomic, "alias"), "dir");
    const access = { ...f.access, sharedRoots: [join(f.home, "workspace", "PAW"), f.atomic] };
    for (const path of [privateFile, join(f.atomic, "alias", "note.txt")]) {
      await expect(openMessageFile(path, [f.home], access)).rejects.toMatchObject({ status: 403 });
    }
    const botFile = join(f.data, "bots", "private", "SOUL.md");
    mkdirSync(join(f.data, "bots", "private"), { recursive: true }); writeFileSync(botFile, "private");
    await expect(openMessageFile(botFile, [f.conversation], { ...f.access, sharedRoots: [f.home] })).rejects.toMatchObject({ status: 403 });
  });

  it("refuses a shared root replaced with a symlink to the whole workspace", async () => {
    const f = fixture();
    const file = join(f.home, "workspace", "unshared.txt"); writeFileSync(file, "private");
    rmSync(f.reports, { recursive: true }); symlinkSync(join(f.home, "workspace"), f.reports, "dir");
    await expect(openMessageFile(join(f.reports, "unshared.txt"), [f.conversation], f.access)).rejects.toMatchObject({ status: 403 });
  });

  it("uses filesystem identity for case instead of lowercasing distinct folders", async () => {
    const f = fixture();
    const file = join(f.reports, "Report.html"); writeFileSync(file, "report");
    const alternate = join(f.home, "workspace", "reports", "report.html");
    const resolves = await realpath(alternate).catch(() => null);
    if (resolves) {
      const opened = await openMessageFile(alternate, [f.conversation], f.access);
      await opened.handle.close();
    } else {
      const other = join(f.home, "workspace", "reports"); mkdirSync(other);
      writeFileSync(alternate, "different folder");
      await expect(openMessageFile(alternate, [f.conversation], f.access)).rejects.toMatchObject({ status: 403 });
    }
  });

  it("persists canonical roots and disabling, rejects broad roots, fails closed on corrupt settings", async () => {
    const f = fixture();
    await f.settings.save(["~/workspace/Reports"], [f.data, f.personal]);
    expect(new SharedDeliverables(f.data, f.home).current()).toEqual([await realpath(f.reports)]);
    for (const path of [f.home, join(f.home, "workspace"), f.personal, f.data, "relative", "/missing-avery-folder"]) {
      await expect(f.settings.save([path], [f.data, f.personal])).rejects.toThrow();
    }
    await f.settings.save([], [f.data, f.personal]);
    expect(new SharedDeliverables(f.data, f.home).current()).toEqual([]);
    writeFileSync(join(f.data, "shared-deliverables.json"), "broken");
    expect(new SharedDeliverables(f.data, f.home).current()).toEqual([]);
  });

  it("excludes restricted room cwd and every pinned task from shared access", async () => {
    const f = fixture();
    const store = new Store(() => ({ instanceId: "claude", model: "claude-sonnet-5" }));
    const bot = store.createBot({ name: "Avery" });
    const room = store.createGroup("Restricted room", [bot.id]);
    const paths = ["configured", "pinned", "old-task"].map(name => join(f.reports, name));
    for (const path of paths) {
      mkdirSync(path); writeFileSync(join(path, "report.html"), "restricted");
    }
    room.cwd = paths[0];
    room.pinnedCwd = paths[1];
    store.createGroupTask(room.id, "Earlier task", false)!.pinnedCwd = paths[2];
    const access = () => sharedDeliverableAccess(f.settings, {
      dataDir: f.data, pawRoot: join(f.home, "workspace", "PAW"), store,
      senderId: bot.id, canSeeBot: () => true, canSeeGroup: () => true,
    });
    room.audienceFloor = "admins";
    for (const path of paths) {
      await expect(openMessageFile(join(path, "report.html"), [f.conversation], access()))
        .rejects.toMatchObject({ status: 403 });
      await expect(f.settings.save([path], access().sharedBlockedRoots!)).rejects.toThrow();
    }
    // Existing authorized room roots remain usable; only shared expansion is denied.
    const own = await openMessageFile(join(paths[0]!, "report.html"), [paths[0]!], access());
    await own.handle.close();
    room.audienceFloor = undefined;
    bot.visibility = "admins";
    expect(access().sharedBlockedRoots).toEqual(expect.arrayContaining(paths));
    bot.visibility = "everyone";
    const hidden = sharedDeliverableAccess(f.settings, {
      dataDir: f.data, pawRoot: join(f.home, "workspace", "PAW"), store,
      canSeeBot: () => true, canSeeGroup: () => false,
    });
    expect(hidden.sharedBlockedRoots).toEqual(expect.arrayContaining(paths));
  });

  it("lets only the owner open a visible teammate's task files, never its memory or a private bot's files", async () => {
    const f = fixture();
    const store = new Store(() => ({ instanceId: "claude", model: "claude-sonnet-5" }));
    const [chibi, helper, hidden, own] = ["Chibi", "Helper", "Hidden", "Private"].map(name => store.createBot({ name }));
    store.patchBot(own!.id, { personal: true });
    const put = (...parts: string[]) => {
      const path = join(f.data, ...parts);
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, "handoff");
      return path;
    };
    const access = (ownerViewer: boolean) => sharedDeliverableAccess(f.settings, {
      dataDir: f.data, pawRoot: join(f.home, "workspace", "PAW"), store, senderId: chibi!.id, ownerViewer,
      canSeeBot: id => id !== hidden!.id, canSeeGroup: () => true,
    });
    const handoff = put("task-workspaces", helper!.id, "thread", "handoff.html");
    for (const path of [handoff, put("task-workspaces", chibi!.id, "other-chat", "a.html")]) {
      const opened = await openMessageFile(path, [f.conversation], access(true));
      await opened.handle.close();
    }
    await expect(openMessageFile(handoff, [f.conversation], access(false))).rejects.toMatchObject({ status: 403 });
    symlinkSync(put("config.json"), join(f.data, "task-workspaces", helper!.id, "thread", "link.json"));
    for (const path of [
      put("task-workspaces", hidden!.id, "thread", "a.html"), put("task-workspaces", own!.id, "thread", "a.html"),
      put("workspaces", helper!.id, "MEMORY.md"), put("bots", helper!.id, "a.json"),
      join(f.data, "config.json"), join(f.data, "task-workspaces", helper!.id, "thread", "link.json"),
    ]) await expect(openMessageFile(path, [f.conversation], access(true)), path).rejects.toMatchObject({ status: 403 });
  });

  it("limits Settings to the computer owner, not service callers or workspace members", () => {
    expect(sharedDeliverablesOwner({ kind: "loopback", scopes: ["admin"] })).toBe(true);
    expect(sharedDeliverablesOwner({ kind: "loopback", trust: "service", scopes: ["admin"] })).toBe(false);
    const paired = { kind: "session", via: "bearer", scopes: ["admin"], session: { id: "avery", tokenHash: "unused", label: "Avery phone", scopes: ["admin"], createdAt: 0, lastSeenAt: 0, expiresAt: 1 } } as RequestAuth;
    expect(sharedDeliverablesOwner(paired)).toBe(true);
    expect(sharedDeliverablesOwner({ ...paired, scopes: ["client"] })).toBe(false);
    expect(sharedDeliverablesOwner({ ...paired, session: { email: "avery@example.com" } } as RequestAuth)).toBe(false);
  });
});
