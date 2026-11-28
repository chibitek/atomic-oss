import { beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@/state/store", () => ({ api: fixture.api }));

import { loadRepos, offerWorktreeCleanup, onWorktreeCleanupOffer, publishRepos, reorderRepoIds, threadRepoLinks } from "./repos";

const worktree = (threadId: string) => ({
  threadId, repoId: "api", repoName: "api", repoPath: "/r/api", path: `/data/worktrees/api/${threadId}`,
  branch: `atomic/maus/${threadId}`, baseBranch: "main", createdAt: 1, owner: { kind: "bot" as const, id: "b", name: "Maus" }, title: "T",
});

describe("threadRepoLinks", () => {
  it("shows the thread's own list, else the parent's, and says where it came from", () => {
    expect(threadRepoLinks({ repoIds: ["web"] }, { repoIds: ["api"] }, "bot")).toEqual({ ids: ["web"], source: "thread" });
    expect(threadRepoLinks({}, { repoIds: ["api", "web"] }, "bot")).toEqual({ ids: ["api", "web"], source: "bot" });
    expect(threadRepoLinks(undefined, { repoIds: ["docs"] }, "group")).toEqual({ ids: ["docs"], source: "group" });
    expect(threadRepoLinks({}, {}, "group")).toEqual({ ids: [], source: "none" });
  });

  it("keeps a pinned primary first, the way the turn uses it", () => {
    expect(threadRepoLinks({ repoPrimary: "api" }, { repoIds: ["web", "api"] }, "bot").ids).toEqual(["api", "web"]);
  });
});

describe("reorderRepoIds", () => {
  it("moves a repo up or down and never past the ends", () => {
    expect(reorderRepoIds(["a", "b", "c"], 2, -1)).toEqual(["a", "c", "b"]);
    expect(reorderRepoIds(["a", "b"], 0, -1)).toEqual(["a", "b"]);
    expect(reorderRepoIds(["a", "b"], 1, 1)).toEqual(["a", "b"]);
  });

  it("never moves a pinned primary or anything into its place", () => {
    expect(reorderRepoIds(["a", "b", "c"], 0, 1, "a")).toEqual(["a", "b", "c"]);
    expect(reorderRepoIds(["a", "b", "c"], 1, -1, "a")).toEqual(["a", "b", "c"]);
    expect(reorderRepoIds(["a", "b", "c"], 1, 1, "a")).toEqual(["a", "c", "b"]);
  });
});

describe("worktree cleanup offers", () => {
  beforeEach(() => fixture.api.mockReset());

  it("offers cleanup only for a thread that has a worktree once the list is known", async () => {
    const offered: string[] = [];
    const stop = onWorktreeCleanupOffer((threadId) => offered.push(threadId));
    fixture.api.mockResolvedValue({ repos: [], worktrees: [worktree("t1")] });
    await loadRepos(true);
    offerWorktreeCleanup("t1");
    offerWorktreeCleanup("t2");
    expect(offered).toEqual(["t1"]);
    publishRepos({ repos: [], worktrees: [] });
    offerWorktreeCleanup("t1");
    expect(offered).toEqual(["t1"]);
    stop();
  });
});
