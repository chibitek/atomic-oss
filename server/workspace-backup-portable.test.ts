// Restoring on another computer: a different user name and home folder,
// secrets only inside encrypted backups, and damage refused before any change.
// Every home here is a disposable temp folder, never a real app data folder.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyPendingWorkspaceRestore, commitPendingWorkspaceRestore, createWorkspaceBackup, stageWorkspaceBackup } from "./workspace-backup.ts";
import { encodedProjectDir, rebasePath, rebaseText, restorePathPairs } from "./workspace-restore-paths.ts";

const PASSWORD = "correct horse battery staple";
const SECRET = "fixture-provider-token-value";
const scratch: string[] = [];
const realHome = process.env.HOME;
afterEach(() => {
  process.env.HOME = realHome;
  for (const root of scratch.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A home folder for a fictional user, with Atomic's data folder inside. */
function home(user: string): { home: string; data: string } {
  const root = mkdtempSync(join(tmpdir(), "omb-portable-"));
  scratch.push(root);
  const homeDir = join(root, "Users", user);
  const data = join(homeDir, ".atomic-app");
  mkdirSync(data, { recursive: true });
  return { home: homeDir, data };
}
const json = (path: string, value: unknown) => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, JSON.stringify(value)); };
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));

/** Source workspace owned by "avery": bots pointing into its home, a memory
 * file naming its paths, provider login files and a credential-bearing config. */
function sourceWorkspace() {
  const source = home("avery");
  process.env.HOME = source.home;
  mkdirSync(join(source.home, "repos", "site"), { recursive: true });
  json(join(source.data, "bots.json"), [
    { id: "bot", cwd: join(source.home, "repos", "site"), tasks: [{ threadId: "t", cwd: join(source.data, "task-workspaces", "bot", "t") }] },
    { id: "gone", cwd: join(source.home, "only-on-source") },
  ]);
  mkdirSync(join(source.data, "task-workspaces", "bot", "t"), { recursive: true });
  json(join(source.data, "config.json"), { language: "en", apiKey: SECRET });
  json(join(source.data, "workspace-credentials.json"), { token: SECRET });
  json(join(source.data, "providers", "account", "auth.json"), { token: SECRET });
  const project = join(source.data, "providers", "account", "projects", encodedProjectDir(join(source.home, "repos", "site")));
  json(join(project, "memory.json"), { note: `Lives in ${join(source.home, "repos", "site")}` });
  writeFileSync(join(source.data, "providers", "account", "MEMORY.md"), `Notes in ${source.data}/memory and ${source.home}/repos/site.`);
  return source;
}

async function restoreInto(target: { home: string; data: string }, path: string, password?: string) {
  process.env.HOME = target.home;
  const staged = await stageWorkspaceBackup(target.data, path, { password });
  commitPendingWorkspaceRestore(target.data, staged.id);
  return { staged, result: applyPendingWorkspaceRestore(target.data) };
}

describe("path rewriting", () => {
  it("moves the data folder first, then the home, at path boundaries only", () => {
    const pairs = restorePathPairs({ dataDir: "/Users/avery/.atomic-app", home: "/Users/avery" }, { dataDir: "/Users/robin/Library/Atomic", home: "/Users/robin" });
    expect(rebasePath("/Users/avery/.atomic-app/workspaces/bot", pairs)).toBe("/Users/robin/Library/Atomic/workspaces/bot");
    expect(rebasePath("/Users/avery/repos/site", pairs)).toBe("/Users/robin/repos/site");
    expect(rebasePath("/Users/averyl/repos", pairs)).toBe("/Users/averyl/repos");
    expect(rebaseText("cd /Users/avery/repos && ls /Users/avery/.atomic-app/x", pairs)).toBe("cd /Users/robin/repos && ls /Users/robin/Library/Atomic/x");
  });
});

describe("portable workspace restore", () => {
  it("restores an encrypted backup with secrets under a different user name and home", async () => {
    const source = sourceWorkspace();
    const bundle = { credentials: { mcpSecrets: { fixture: SECRET } }, vaultKey: null };
    const exported = await createWorkspaceBackup(source.data, { password: PASSWORD, includeSecrets: true, secrets: bundle });
    expect(exported.summary).toMatchObject({ encrypted: true, secrets: true });
    expect(readFileSync(exported.path).includes(Buffer.from(SECRET))).toBe(false);

    const target = home("robin");
    mkdirSync(join(target.home, "repos", "site"), { recursive: true });
    json(join(target.data, "providers", "native-vault", "key.bin"), { sealed: "this computer" });
    const { staged, result } = await restoreInto(target, exported.path, PASSWORD);
    expect(staged.secrets).toEqual(bundle);
    // The desktop secrets were handed over in memory, never left on disk.
    expect(existsSync(join(target.data, ".backups", staged.id, "staged", "secrets.json"))).toBe(false);
    expect(result).toMatchObject({ restored: true });

    const bots = readJson(join(target.data, "bots.json"));
    expect(bots[0].cwd).toBe(join(target.home, "repos", "site"));
    expect(bots[0].tasks[0].cwd).toBe(join(target.data, "task-workspaces", "bot", "t"));
    expect(result.unresolvedPaths).toEqual([join(target.home, "only-on-source")]);
    expect(readJson(join(target.data, "config.json")).apiKey).toBe(SECRET);
    expect(readJson(join(target.data, "providers", "account", "auth.json")).token).toBe(SECRET);
    expect(readFileSync(join(target.data, "providers", "account", "MEMORY.md"), "utf8")).toBe(`Notes in ${target.data}/memory and ${target.home}/repos/site.`);
    const project = join(target.data, "providers", "account", "projects", encodedProjectDir(join(target.home, "repos", "site")));
    expect(readJson(join(project, "memory.json")).note).toBe(`Lives in ${join(target.home, "repos", "site")}`);
    // The vault key file is sealed to its own computer; the target keeps its own.
    expect(readJson(join(target.data, "providers", "native-vault", "key.bin"))).toEqual({ sealed: "this computer" });
  });

  it("leaves every secret out of an unencrypted backup and says what needs entering again", async () => {
    const source = sourceWorkspace();
    await expect(createWorkspaceBackup(source.data, { includeSecrets: true })).rejects.toThrow();
    await expect(createWorkspaceBackup(source.data, { secrets: { credentials: { mcpSecrets: { fixture: SECRET } }, vaultKey: null } })).rejects.toThrow();
    const exported = await createWorkspaceBackup(source.data, {});
    expect(exported.summary).toMatchObject({ encrypted: false, secrets: false });
    expect(exported.summary.warnings.join(" ")).toMatch(/not encrypted/i);
    // A plain backup is readable bytes, so this search is meaningful.
    expect(readFileSync(exported.path).includes(Buffer.from(SECRET))).toBe(false);

    const target = home("robin");
    const { staged, result } = await restoreInto(target, exported.path);
    expect(staged.secrets ?? null).toBeNull();
    expect(result).toMatchObject({ restored: true });
    expect(readJson(join(target.data, "config.json"))).not.toHaveProperty("apiKey");
    expect(existsSync(join(target.data, "workspace-credentials.json"))).toBe(false);
    expect(existsSync(join(target.data, "providers", "account", "auth.json"))).toBe(false);
  });

  it("refuses a wrong passphrase or a damaged file and changes nothing", async () => {
    const source = sourceWorkspace();
    const encrypted = await createWorkspaceBackup(source.data, { password: PASSWORD, includeSecrets: true, secrets: { credentials: {}, vaultKey: null } });
    const plain = await createWorkspaceBackup(source.data, {});
    const target = home("robin");
    json(join(target.data, "bots.json"), [{ id: "keep" }]);
    process.env.HOME = target.home;
    await expect(stageWorkspaceBackup(target.data, encrypted.path, { password: "a different passphrase" })).rejects.toThrow(/incorrect|damaged/);
    await expect(stageWorkspaceBackup(target.data, encrypted.path, {})).rejects.toThrow(/encrypted/);
    for (const path of [encrypted.path, plain.path]) {
      const bytes = readFileSync(path);
      bytes[Math.floor(bytes.length / 2)] ^= 0xff;
      writeFileSync(path, bytes);
    }
    await expect(stageWorkspaceBackup(target.data, encrypted.path, { password: PASSWORD })).rejects.toThrow(/damaged/);
    await expect(stageWorkspaceBackup(target.data, plain.path, {})).rejects.toThrow(/damaged/);
    expect(readJson(join(target.data, "bots.json"))).toEqual([{ id: "keep" }]);
    expect(applyPendingWorkspaceRestore(target.data)).toMatchObject({ restored: false });
  });
});
