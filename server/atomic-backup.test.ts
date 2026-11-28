import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { backupBrowserProfiles, listSavedBackups, localVmWorkspaces, readBackupHistory, saveWorkspaceBackup, savedBackupPath, savedWorkspaceBackupFile } from "./atomic-backup.ts";

const temp = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

function workspace(dataDir: string, name = "vm-home") {
  const dir = name === "vm-home" ? join(dataDir, "vm-home") : join(dataDir, "vm-homes", name);
  const profile = join(dir, ".browser-profiles", "mozilla", "firefox", "abc.default-esr");
  mkdirSync(profile, { recursive: true });
  writeFileSync(join(profile, "logins.json"), "v1");
  writeFileSync(join(profile, ".parentlock"), "");
  mkdirSync(join(profile, "cache2"));
  writeFileSync(join(profile, "cache2", "blob"), "x".repeat(100));
  return { dir, profile };
}

describe("Local VM browser backups", () => {
  it("keeps latest and previous, records history, and leaves locks and caches out", async () => {
    const dataDir = temp("vm-data-");
    const root = temp("atomic-backup-");
    const { dir, profile } = workspace(dataDir);
    let clock = Date.parse("2026-09-27T12:00:00Z");
    const now = () => new Date(clock);

    const first = await backupBrowserProfiles(dir, { root, now });
    expect(first).toMatchObject({ vm: "shared", kind: "local-vm-browser", path: join(root, "local-vm", "shared", "latest") });
    const latestProfile = join(root, "local-vm", "shared", "latest", "mozilla", "firefox", "abc.default-esr");
    expect(readFileSync(join(latestProfile, "logins.json"), "utf8")).toBe("v1");
    expect(existsSync(join(latestProfile, ".parentlock"))).toBe(false);
    expect(existsSync(join(latestProfile, "cache2"))).toBe(false);

    clock += 60 * 60_000;
    expect(await backupBrowserProfiles(dir, { root, now }), "unchanged profiles are not copied again").toBeNull();

    writeFileSync(join(profile, "logins.json"), "v2");
    const later = new Date(Date.now() + 10_000);
    utimesSync(join(profile, "logins.json"), later, later);
    clock += 60 * 60_000;
    await backupBrowserProfiles(dir, { root, now });
    expect(readFileSync(join(latestProfile, "logins.json"), "utf8")).toBe("v2");
    expect(readFileSync(join(root, "local-vm", "shared", "previous", "mozilla", "firefox", "abc.default-esr", "logins.json"), "utf8")).toBe("v1");

    const history = await readBackupHistory(root);
    expect(history.map((entry) => entry.at)).toEqual(["2026-09-27T12:00:00.000Z", "2026-09-27T14:00:00.000Z"]);
  });

  it("skips a Local VM with no browser profile yet and finds per-bot workspaces", async () => {
    const dataDir = temp("vm-data-");
    mkdirSync(join(dataDir, "vm-home"));
    const { dir } = workspace(dataDir, "0123456789abcdef");
    expect(await backupBrowserProfiles(join(dataDir, "vm-home"), { root: temp("atomic-backup-") })).toBeNull();
    expect(await localVmWorkspaces(dataDir)).toEqual([join(dataDir, "vm-home"), dir]);
    expect((await backupBrowserProfiles(dir, { root: temp("atomic-backup-") }))?.vm).toBe("0123456789abcdef");
  });
});

describe("saved backups in ~/atomic_backup", () => {
  it("keeps a copy of each export and lists workspace backups with the two Local VM copies, newest first", async () => {
    const root = temp("atomic-backup-");
    const dataDir = temp("vm-data-");
    const { dir, profile } = workspace(dataDir);
    let clock = Date.parse("2026-09-27T10:00:00Z");
    const now = () => new Date(clock);

    await backupBrowserProfiles(dir, { root, now });
    writeFileSync(join(profile, "logins.json"), "v2");
    const later = new Date(Date.now() + 10_000);
    utimesSync(join(profile, "logins.json"), later, later);
    clock += 60 * 60_000;
    await backupBrowserProfiles(dir, { root, now });

    const exported = join(temp("export-"), "job.ombbackup");
    writeFileSync(exported, "encrypted");
    clock += 60 * 60_000;
    const saved = await saveWorkspaceBackup(exported, "2026-09-27T12:00:00.123Z", { root, now });
    expect(saved.path).toBe(join(root, "workspace", "Atomic-2026-09-27T12-00-00Z.ombbackup"));

    const list = await listSavedBackups(root);
    expect(list.map((entry) => [entry.kind, entry.slot ?? null, entry.at])).toEqual([
      ["workspace", null, "2026-09-27T12:00:00.000Z"],
      ["local-vm-browser", "latest", "2026-09-27T11:00:00.000Z"],
      ["local-vm-browser", "previous", "2026-09-27T10:00:00.000Z"],
    ]);
  });

  it("imports only .ombbackup files inside workspace/, never a path outside the backup folder", async () => {
    const root = temp("atomic-backup-");
    mkdirSync(join(root, "workspace"));
    const inside = join(root, "workspace", "Atomic-1.ombbackup");
    writeFileSync(inside, "x");
    const outside = join(temp("elsewhere-"), "Atomic-2.ombbackup");
    writeFileSync(outside, "x");
    symlinkSync(outside, join(root, "workspace", "link.ombbackup"));

    expect(savedWorkspaceBackupFile(inside, root)).toBe(realpathSync(inside));
    expect(savedWorkspaceBackupFile(outside, root)).toBeNull();
    expect(savedWorkspaceBackupFile(join(root, "workspace", "link.ombbackup"), root)).toBeNull();
    expect(savedWorkspaceBackupFile(join(root, "workspace", "..", "workspace", "Atomic-1.ombbackup"), root)).toBe(realpathSync(inside));
    expect(savedBackupPath(join(root, "..", "etc"), root)).toBeNull();
  });
});
