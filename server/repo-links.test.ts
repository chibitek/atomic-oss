// Which repos a turn works in: inheritance from the bot or room, the primary
// fixed after the first turn, the checks on a thread's own list, and the
// "Linked repos" note (including hosts that do not mount them).
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

import { checkedThreadRepoPatch, delegatedThreadRepoIds, planTurnRepos, repoPromptSection } from "./repo-links.ts";
import { buildSystemPrompt } from "./system-prompt.ts";
import { effectiveRepoIds, turnRepoOrder, type Repo } from "../shared/repos.ts";

let root: string;
const repos = new Map<string, Repo>();
const repo = (id: string) => repos.get(id);
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "repo-links-")));
  for (const id of ["api", "web", "docs"]) {
    const path = join(root, id);
    mkdirSync(path);
    repos.set(id, { id, name: id, path, remoteUrl: null, defaultBranch: "main", addedAt: 1 });
  }
  repos.set("gone", { id: "gone", name: "gone", path: join(root, "gone"), remoteUrl: null, defaultBranch: null, addedAt: 1 });
});

describe("inheritance", () => {
  it("uses the thread's own list, else the bot's or room's", () => {
    expect(effectiveRepoIds(["web"], ["api"], "bot")).toEqual({ ids: ["web"], source: "thread" });
    expect(effectiveRepoIds([], ["api"], "bot")).toEqual({ ids: [], source: "thread" });
    expect(effectiveRepoIds(undefined, ["api", "web"], "bot")).toEqual({ ids: ["api", "web"], source: "bot" });
    expect(effectiveRepoIds(undefined, ["docs"], "group")).toEqual({ ids: ["docs"], source: "group" });
    expect(effectiveRepoIds(undefined, undefined, "group")).toEqual({ ids: [], source: "none" });
  });

  it("plans a new thread from its bot: first repo primary, the rest additional", () => {
    const plan = planTurnRepos({}, { kind: "bot", repoIds: ["api", "web", "docs"] }, false, repo);
    expect(plan.source).toBe("bot");
    expect(plan.primary?.id).toBe("api");
    expect(plan.additional.map((r) => r.id)).toEqual(["web", "docs"]);
    expect(plan.pinPrimary).toBe(true);
    expect(plan.createWorktree).toBe(false);
  });

  it("plans a room thread from its room and asks for a worktree by the room default", () => {
    const plan = planTurnRepos({}, { kind: "group", repoIds: ["web"], worktreeDefault: true }, false, repo);
    expect(plan).toMatchObject({ source: "group", primary: { id: "web" }, createWorktree: true });
    expect(planTurnRepos({ worktree: false }, { kind: "group", repoIds: ["web"], worktreeDefault: true }, false, repo).createWorktree).toBe(false);
  });

  it("reports repos that were removed or whose folder is gone, and skips them", () => {
    const plan = planTurnRepos({ repoIds: ["gone", "api", "unknown"] }, { kind: "bot" }, false, repo);
    expect(plan.primary).toBeNull();
    expect(plan.additional.map((r) => r.id)).toEqual(["api"]);
    expect(plan.unavailable).toEqual(["gone", "unknown"]);
  });
});

describe("first-turn fixing", () => {
  it("keeps the pinned primary first however the list is reordered or inherited", () => {
    expect(turnRepoOrder(["web", "api"], "api")).toEqual({ primary: "api", additional: ["web"] });
    const plan = planTurnRepos({ repoPrimary: "api" }, { kind: "bot", repoIds: ["web", "docs"] }, true, repo);
    expect(plan.primary?.id).toBe("api");
    expect(plan.additional.map((r) => r.id)).toEqual(["web", "docs"]);
    expect(plan.pinPrimary).toBe(false);
  });

  it("treats a thread that already ran without repos as started without one", () => {
    const plan = planTurnRepos({}, { kind: "bot", repoIds: ["api", "web"] }, true, repo);
    expect(plan.primary).toBeNull();
    expect(plan.additional.map((r) => r.id)).toEqual(["api", "web"]);
    // pinned now (as null), and never a worktree for a thread that already ran
    expect(plan.pinPrimary).toBe(true);
    expect(planTurnRepos({ worktree: true }, { kind: "bot", repoIds: ["api"] }, true, repo).createWorktree).toBe(false);
  });

  it("refuses a new primary after the first turn but lets additional repos change", () => {
    const known = (id: string) => repos.has(id);
    const pinned = { repoPrimary: "api" };
    expect(checkedThreadRepoPatch(pinned, true, { repoIds: ["web", "api"] }, known)).toMatchObject({ ok: false, status: 409 });
    expect(checkedThreadRepoPatch(pinned, true, { repoIds: ["web"] }, known)).toMatchObject({ ok: false, status: 409 });
    expect(checkedThreadRepoPatch(pinned, true, { repoIds: ["api", "web", "docs"] }, known)).toEqual({ ok: true, patch: { repoIds: ["api", "web", "docs"] } });
    // before the first turn anything goes
    expect(checkedThreadRepoPatch({}, false, { repoIds: ["web", "api"] }, known)).toEqual({ ok: true, patch: { repoIds: ["web", "api"] } });
    // a thread that started without a repo may link any as additional
    expect(checkedThreadRepoPatch({ repoPrimary: null }, true, { repoIds: ["web"] }, known)).toMatchObject({ ok: true });
  });

  it("fixes the worktree choice after the first turn", () => {
    const known = () => true;
    expect(checkedThreadRepoPatch({}, false, { worktree: true }, known)).toEqual({ ok: true, patch: { worktree: true } });
    expect(checkedThreadRepoPatch({ repoPrimary: "api" }, true, { worktree: true }, known)).toMatchObject({ ok: false, status: 409 });
    expect(checkedThreadRepoPatch({ repoPrimary: "api", worktree: true }, true, { worktree: true }, known)).toMatchObject({ ok: true });
  });

  it("validates ids: known, distinct, bounded", () => {
    const known = (id: string) => repos.has(id);
    expect(checkedThreadRepoPatch({}, false, { repoIds: ["nope"] }, known)).toMatchObject({ ok: false, status: 400 });
    expect(checkedThreadRepoPatch({}, false, { repoIds: ["api", "api"] }, known)).toMatchObject({ ok: false, status: 400 });
    expect(checkedThreadRepoPatch({}, false, { repoIds: "api" }, known)).toMatchObject({ ok: false, status: 400 });
    expect(checkedThreadRepoPatch({}, false, { repoIds: Array.from({ length: 9 }, (_, i) => `r${i}`) }, () => true)).toMatchObject({ ok: false, status: 400 });
    expect(checkedThreadRepoPatch({ repoIds: ["api"] }, false, { repoIds: null }, known)).toEqual({ ok: true, patch: { repoIds: null } });
  });
});

describe("the Linked repos note", () => {
  const api = () => repos.get("api")!;
  const web = () => repos.get("web")!;

  it("names the primary as the working folder and every additional repo", () => {
    const text = repoPromptSection({ primary: api(), additional: [web()] }, "host", api().path);
    expect(text).toContain(`Primary: api [repo id: api] at ${api().path} (default branch main), your working folder`);
    expect(text).toContain(`Also linked: web [repo id: web] at ${web().path}`);
    expect(text).not.toContain("not mounted");
  });

  it("points a worktree thread at its worktree and away from the person's checkout", () => {
    const worktree = { repoId: "api", path: "/data/worktrees/api/abc", branch: "atomic/maus/abc", baseBranch: "main", createdAt: 1 };
    const text = repoPromptSection({ primary: api(), additional: [], worktree }, "host", worktree.path);
    expect(text).toContain("worktree at /data/worktrees/api/abc on branch atomic/maus/abc");
    expect(text).toContain("leave it alone");
  });

  it("says that a Local VM or cloud computer does not mount the repos", () => {
    expect(repoPromptSection({ primary: api(), additional: [] }, "vm", api().path)).toContain("Local VM does not have them mounted");
    expect(repoPromptSection({ primary: api(), additional: [] }, "cloud-computer", api().path)).toContain("cloud computer does not have them mounted");
    expect(repoPromptSection({ primary: api(), additional: [web()] }, "cloud-run", undefined)).toMatch(/Linked repos: api, web\. .*not mounted/);
  });

  it("is empty without repos and rides the volatile half of the prompt", () => {
    expect(repoPromptSection({ primary: null, additional: [] }, "host", undefined)).toBe("");
    const text = repoPromptSection({ primary: null, additional: [web()] }, "host", "/elsewhere");
    const prompt = buildSystemPrompt("persona", "", [{ id: "repos", label: "Linked repos", text }]);
    expect(prompt.stable).not.toContain("Linked repos");
    expect(prompt.volatileSections).toEqual([{ id: "repos", label: "Linked repos", text }]);
  });
});

describe("delegation", () => {
  it("gives a fresh delegated thread the named or inherited repos", () => {
    expect(delegatedThreadRepoIds({}, false, ["api", "web"])).toEqual(["api", "web"]);
    expect(delegatedThreadRepoIds({}, false, [])).toEqual([]);
    expect(delegatedThreadRepoIds({}, false, undefined)).toBeUndefined();
  });

  it("never replaces a thread's own list, and keeps a pinned primary first", () => {
    expect(delegatedThreadRepoIds({ repoIds: ["docs"] }, false, ["api"])).toBeUndefined();
    expect(delegatedThreadRepoIds({ repoPrimary: "docs" }, true, ["api", "web"])).toEqual(["docs", "api", "web"]);
    expect(delegatedThreadRepoIds({ repoPrimary: "api" }, true, ["web", "api"])).toEqual(["api", "web"]);
    expect(delegatedThreadRepoIds({}, true, ["api"])).toEqual(["api"]);
  });
});
