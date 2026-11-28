import { describe, expect, it } from "vitest";
import { JobFailure, SetupJobs } from "./setup-jobs.ts";

describe("setup jobs", () => {
  it("reports progress, then success", async () => {
    const jobs = new SetupJobs();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const job = jobs.start("ollama-install", "ollama", async (context) => {
      context.update({ phase: "downloading", received: 50, total: 100 });
      await gate;
    });
    await Promise.resolve();
    expect(jobs.get(job.id)).toMatchObject({ state: "running", phase: "downloading", received: 50, total: 100 });
    release();
    expect(await jobs.settled(job.id)).toMatchObject({ state: "succeeded" });
  });

  it("joins a second click to the job already running", () => {
    const jobs = new SetupJobs();
    const first = jobs.start("engine-install", "grok", () => new Promise(() => {}));
    const second = jobs.start("engine-install", "grok", () => Promise.resolve());
    expect(second.id).toBe(first.id);
    expect(jobs.start("engine-install", "cursor", () => Promise.resolve()).id).not.toBe(first.id);
  });

  it("keeps a failure's reason word and its technical detail apart", async () => {
    const jobs = new SetupJobs();
    const job = jobs.start("engine-install", "kimi", async () => {
      throw new JobFailure("download", "curl: (6) Could not resolve host: code.kimi.com");
    });
    expect(await jobs.settled(job.id)).toMatchObject({ state: "failed", reason: "download", detail: "curl: (6) Could not resolve host: code.kimi.com" });
    const plain = jobs.start("engine-install", "qwen", async () => {
      throw new Error("boom");
    });
    expect(await jobs.settled(plain.id)).toMatchObject({ state: "failed", reason: "failed", detail: "boom" });
  });

  it("cancels: the task sees the abort and the job stays cancelled", async () => {
    const jobs = new SetupJobs();
    let aborted = false;
    const job = jobs.start("podman-download", "podman", (context) => new Promise((_, reject) => {
      context.signal.addEventListener("abort", () => {
        aborted = true;
        reject(new Error("aborted"));
      });
    }));
    expect(jobs.cancel(job.id)).toBe(true);
    expect(await jobs.settled(job.id)).toMatchObject({ state: "cancelled" });
    expect(aborted).toBe(true);
    expect(jobs.cancel(job.id)).toBe(false);
  });
});
