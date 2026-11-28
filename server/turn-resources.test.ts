import { existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TurnResources, folderHeldElsewhere, queuedTurnFolder, workspaceResource } from "./turn-resources.ts";

const a = { threadId: "a", generation: "1" };
const b = { threadId: "b", generation: "2" };

describe("thread resource ownership", () => {
  it("allows independent resources but holds the same screen across calls", () => {
    const leases = new TurnResources();
    expect(leases.claim("computer:host", a)).toBe(true);
    expect(leases.claim("computer:host", a)).toBe(true);
    expect(leases.claim("computer:host", b)).toBe(false);
    expect(leases.blocker("computer:host", b)).toEqual(a);
    expect(leases.blocker("computer:host", a)).toBeUndefined();
    expect(leases.claim("browser:other", b)).toBe(true);
    leases.release(a);
    expect(leases.blocker("computer:host", b)).toBeUndefined();
    expect(leases.claim("computer:host", b)).toBe(true);
    leases.release(a);
    expect(leases.owns("computer:host", b)).toBe(true);
  });

  it("does not release a replacement generation", () => {
    const leases = new TurnResources();
    const next = { ...a, generation: "next" };
    expect(leases.claim("browser:one", a)).toBe(true);
    expect(leases.claim("browser:one", next)).toBe(false);
    leases.release(a);
    expect(leases.claim("browser:one", next)).toBe(true);
    leases.release(a);
    expect(leases.owns("browser:one", next)).toBe(true);
  });

  it("releases one resource early without dropping the owner's others", () => {
    const leases = new TurnResources();
    expect(leases.claim("computer:vm:shared", a)).toBe(true);
    expect(leases.claim("browser:one", a)).toBe(true);
    leases.releaseOne("computer:vm:shared", a);
    expect(leases.owns("computer:vm:shared", a)).toBe(false);
    expect(leases.claim("computer:vm:shared", b)).toBe(true);
    expect(leases.owns("browser:one", a)).toBe(true);
    // Only the exact owner may drop it: a stale generation is a no-op.
    leases.releaseOne("computer:vm:shared", { ...b, generation: "stale" });
    expect(leases.owns("computer:vm:shared", b)).toBe(true);
  });

  it("prevents parent/child project overlap and symlink aliases, not sibling folders", () => {
    const root = mkdtempSync(join(tmpdir(), "omb-thread-resources-"));
    try {
      mkdirSync(join(root, "project", "nested"), { recursive: true });
      mkdirSync(join(root, "project-other"));
      symlinkSync(join(root, "project"), join(root, "alias"), process.platform === "win32" ? "junction" : "dir");
      const leases = new TurnResources();
      expect(leases.claim(workspaceResource(join(root, "project")), a)).toBe(true);
      expect(leases.claim(workspaceResource(join(root, "alias")), b)).toBe(false);
      expect(leases.claim(workspaceResource(join(root, "project", "nested")), b)).toBe(false);
      expect(leases.claim(workspaceResource(root), b)).toBe(false);
      expect(leases.claim(workspaceResource(join(root, "project-other")), b)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("treats differently cased paths as one workspace on case-insensitive volumes", ({ skip }) => {
    const root = mkdtempSync(join(tmpdir(), "omb-thread-case-"));
    try {
      const folder = join(root, "Project");
      const alias = join(root, "project");
      mkdirSync(folder);
      if (!existsSync(alias)) return skip();
      expect(workspaceResource(alias)).toBe(workspaceResource(folder));
      const leases = new TurnResources();
      expect(leases.claim(workspaceResource(folder), a)).toBe(true);
      expect(leases.claim(workspaceResource(alias), b)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("queued turn folder", () => {
  const repo = { id: "r1", name: "atomic", path: "/repos/atomic" } as never;
  const worktree = { repoId: "r1", path: "/data/worktrees/t1", branch: "b", baseBranch: "main", createdAt: 0 };

  it("predicts the folder a coordinated turn will claim, so a held folder queues instead of failing", () => {
    // The durable pair conversation that hit workspace_busy: pinned to the repo.
    expect(queuedTurnFolder("/repos/atomic", true, null, undefined)).toBe("/repos/atomic");
    expect(queuedTurnFolder(null, true, null, "/bot")).toBeNull();
    expect(queuedTurnFolder(undefined, true, null, "/bot")).toBeNull();
    // A fresh work thread inherits the delegator's repos and starts in the primary.
    expect(queuedTurnFolder(undefined, false, { primary: repo, createWorktree: false }, "/bot")).toBe("/repos/atomic");
    expect(queuedTurnFolder(undefined, false, { primary: repo, createWorktree: false, worktree }, "/bot")).toBe("/data/worktrees/t1");
    expect(queuedTurnFolder(undefined, false, { primary: repo, createWorktree: true }, "/bot")).toBeNull();
    expect(queuedTurnFolder(undefined, false, { primary: null, createWorktree: false }, "/bot")).toBe("/bot");
    expect(queuedTurnFolder(undefined, false, null, undefined)).toBeNull();
  });

  it("waits only while another thread holds the folder", () => {
    const root = mkdtempSync(join(tmpdir(), "omb-queued-"));
    try {
      const leases = new TurnResources();
      expect(folderHeldElsewhere(leases, root, "b")).toBe(false);
      expect(leases.claim(workspaceResource(root), a)).toBe(true);
      expect(folderHeldElsewhere(leases, root, "b")).toBe(true);
      expect(folderHeldElsewhere(leases, join(root, "missing"), "b")).toBe(false);
      expect(folderHeldElsewhere(leases, null, "b")).toBe(false);
      leases.release(a);
      expect(folderHeldElsewhere(leases, root, "b")).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
