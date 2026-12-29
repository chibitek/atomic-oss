// Linked repos through the real isolated app and the fake Claude CLI: a
// bot's repos reach a new thread (primary = working folder, the rest as
// --add-dir, every one named in the turn), the primary is fixed after the
// first turn, and a thread that asks for its own worktree runs in it.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

import { launchVerificationServer, runControlOmb, verificationServerEnvironment } from "../scripts/control-omb.ts";
import { waitForExit } from "./testing/cleanup.ts";
import { gitIn, makeRepo } from "./testing/git-repo.ts";

it("runs a bot's threads in its linked repos and fixes the primary after the first turn", async () => {
  const fixture = await launchVerificationServer();
  // The fixture's PATH holds only node. Restart it on the same data with git
  // added (alone, so no engine CLI on this machine leaks into the fixture).
  let server: ChildProcess | undefined;
  const env = { OPENMAUSBOT_URL: fixture.info.url };
  const api = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${fixture.info.url}${path}`, {
      method, headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() as any };
  };
  const ok = async (method: string, path: string, body?: unknown) => {
    const result = await api(method, path, body);
    expect(result.status, `${method} ${path}: ${JSON.stringify(result.body)}`).toBeLessThan(400);
    return result.body;
  };
  try {
    await waitForExit(fixture.child, { signal: "SIGTERM" });
    const gitBin = join(fixture.info.dataDir, "git-bin");
    mkdirSync(gitBin);
    symlinkSync(execFileSync(process.platform === "win32" ? "where" : "which", ["git"], { encoding: "utf8" }).trim().split(/\r?\n/)[0]!, join(gitBin, process.platform === "win32" ? "git.exe" : "git"));
    const serverEnv = verificationServerEnvironment(process.env, fixture.info.dataDir, Number(new URL(fixture.info.url).port));
    serverEnv.PATH = `${gitBin}${delimiter}${serverEnv.PATH}`;
    const log = openSync(fixture.info.logPath, "a", 0o600);
    server = spawn(process.execPath, [fileURLToPath(new URL("./index.ts", import.meta.url))], {
      cwd: fileURLToPath(new URL("..", import.meta.url)), env: serverEnv, stdio: ["ignore", log, log],
    });
    closeSync(log);
    await expect.poll(async () => {
      try { return (await fetch(`${fixture.info.url}/api/health`)).status; } catch { return 0; }
    }, { timeout: 20_000 }).toBe(200);

    const work = join(fixture.info.dataDir, "work");
    mkdirSync(work, { recursive: true });
    const apiPath = makeRepo(work, "api", { remote: "https://github.com/chibitek/api.git" });
    const webPath = makeRepo(work, "web");
    const apiRepo = (await ok("POST", "/api/repos", { path: apiPath })).repo;
    const webRepo = (await ok("POST", "/api/repos", { path: webPath })).repo;

    const { bot } = await runControlOmb(["new-bot", "--name", "Repo fixture"], { env }) as any;
    await ok("PATCH", `/api/bots/${bot.id}`, { repoIds: [apiRepo.id, webRepo.id] });
    const task = (bots: any[]) => (threadId: string) => bots.find((b) => b.id === bot.id).tasks.find((t: any) => t.threadId === threadId);
    const taskOf = async (threadId: string) => task((await ok("GET", "/api/bots?messages=0")).bots)(threadId);
    const turn = async (threadId: string, text: string) => {
      rmSync(fixture.fixtureDumpPath, { force: true });
      await ok("POST", `/api/bots/${bot.id}/messages`, { text, threadId });
      await runControlOmb(["wait", "--bot", bot.id, "--timeout", "30"], { env });
      await expect.poll(() => existsSync(fixture.fixtureDumpPath), { timeout: 15_000 }).toBe(true);
      return JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8"));
    };

    // The prompt is compared as JSON, where Windows backslashes are escaped.
    const inJson = (text: string) => JSON.stringify(text).slice(1, -1);
    // A new thread inherits the bot's repos.
    const first = (await ok("POST", `/api/bots/${bot.id}/tasks`, {})).bot.threadId as string;
    const sent = await turn(first, "Look at the code");
    expect(sent.cwd).toBe(apiPath);
    expect(sent.argv[sent.argv.indexOf("--add-dir") + 1]).toBe(webPath);
    expect(JSON.stringify(sent.prompt)).toContain(inJson(`Primary: api [repo id: ${apiRepo.id}] at ${apiPath}`));
    expect(JSON.stringify(sent.prompt)).toContain(inJson(`Also linked: web [repo id: ${webRepo.id}] at ${webPath}`));
    expect(await taskOf(first)).toMatchObject({ cwd: apiPath, repoPrimary: apiRepo.id });

    // The primary is fixed; additional repos can still change.
    const moved = await api("PATCH", `/api/repos/threads/${first}`, { repoIds: [webRepo.id, apiRepo.id] });
    expect(moved.status).toBe(409);
    await ok("PATCH", `/api/repos/threads/${first}`, { repoIds: [apiRepo.id] });
    // Reordering the bot's list does not move a thread that already ran.
    await ok("PATCH", `/api/bots/${bot.id}`, { repoIds: [webRepo.id, apiRepo.id] });
    expect(await taskOf(first)).toMatchObject({ cwd: apiPath, repoPrimary: apiRepo.id, repoIds: [apiRepo.id] });

    // A thread with its own worktree of web runs there, on its own branch.
    const second = (await ok("POST", `/api/bots/${bot.id}/tasks`, {})).bot.threadId as string;
    await ok("PATCH", `/api/repos/threads/${second}`, { repoIds: [webRepo.id], worktree: true });
    const inWorktree = await turn(second, "Make a change");
    const created = await taskOf(second);
    expect(created.worktreeInfo).toMatchObject({ repoId: webRepo.id, baseBranch: "main" });
    expect(created.worktreeInfo.branch).toMatch(/^atomic\/repo-fixture\/[a-z0-9]{1,8}$/);
    expect(inWorktree.cwd).toBe(realpathSync(created.worktreeInfo.path));
    expect(created.worktreeInfo.path.startsWith(join(fixture.info.dataDir, "worktrees", "web"))).toBe(true);
    expect(gitIn(created.worktreeInfo.path, "symbolic-ref", "--short", "HEAD")).toBe(created.worktreeInfo.branch);
    expect(gitIn(webPath, "symbolic-ref", "--short", "HEAD")).toBe("main");
    // The worktree choice is fixed now, and the worktree is listed for cleanup.
    expect((await api("PATCH", `/api/repos/threads/${second}`, { worktree: false })).status).toBe(409);
    const listed = await ok("GET", "/api/repos");
    expect(listed.worktrees).toEqual([expect.objectContaining({ threadId: second, repoName: "web", owner: expect.objectContaining({ name: "Repo fixture" }) })]);
    const status = await ok("GET", `/api/repos/worktrees/${second}`);
    expect(status.status).toMatchObject({ exists: true, clean: true });
    // No pull request without the person's confirmation.
    expect((await api("POST", `/api/repos/worktrees/${second}/pull-request`, {})).status).toBe(400);
    await ok("POST", `/api/repos/worktrees/${second}/remove`);
    expect(existsSync(created.worktreeInfo.path)).toBe(false);
    expect((await taskOf(second)).worktreeInfo.removedAt).toEqual(expect.any(Number));
  } finally {
    await waitForExit(server, { signal: "SIGTERM" });
    await fixture.close();
  }
}, 120_000);
