import { createHash } from "node:crypto";
import { appendFileSync, fstatSync, statSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createWorkspaceBackup, stageWorkspaceBackup } from "./workspace-backup.ts";
import { copyRegular } from "./workspace-backup-copy.ts";

const mutation = vi.hoisted(() => ({ afterRead: undefined as ((fd: number) => void) | undefined }));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, readSync: (...args: Parameters<typeof fs.readSync>) => {
    const count = fs.readSync(...args);
    mutation.afterRead?.(args[0]);
    return count;
  } };
});
const roots: string[] = [];
afterEach(() => { mutation.afterRead = undefined; for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function files() {
  const root = mkdtempSync(join(tmpdir(), "atomic-copy-live-")); roots.push(root);
  const source = join(root, "source"); const destination = join(root, "snapshot");
  writeFileSync(source, "original"); return { source, destination };
}
function once(action: () => void) { mutation.afterRead = () => { mutation.afterRead = undefined; action(); }; }
function checksum(path: string) { return createHash("sha256").update(readFileSync(path)).digest("hex"); }

it("captures a finite prefix of a continuously growing file", () => {
  const { source, destination } = files(); const warnings: string[] = [];
  mutation.afterRead = () => appendFileSync(source, "more");
  const result = copyRegular(source, destination, () => warnings.push("changed"));
  mutation.afterRead = undefined;
  expect(result?.sha256).toBe(checksum(destination));
  expect(result?.size).toBe(readFileSync(destination).length);
  expect(readFileSync(destination, "utf8")).toMatch(/^original(?:more)*$/);
  expect(warnings).toEqual(["changed"]);
});
it("keeps the opened file when its path is atomically replaced", () => {
  const { source, destination } = files();
  once(() => { writeFileSync(source + ".new", "replacement"); renameSync(source + ".new", source); });
  const result = copyRegular(source, destination, () => {});
  expect(result?.sha256).toBe(checksum(destination));
  expect(["original", "replacement"]).toContain(readFileSync(destination, "utf8"));
});
it("retries a truncated file and records the actual captured length", () => {
  const { source, destination } = files(); writeFileSync(source, Buffer.alloc(2 * 1024 * 1024, 65));
  once(() => writeFileSync(source, "short"));
  expect(copyRegular(source, destination, () => {})).toMatchObject({ size: 5, sha256: createHash("sha256").update("short").digest("hex") });
  expect(readFileSync(destination, "utf8")).toBe("short");
});
it("still rejects changing staged files during restore", () => {
  const { source, destination } = files(); once(() => appendFileSync(source, "more"));
  expect(() => copyRegular(source, destination)).toThrow(/changed/);
});
it("never follows a source symlink", () => {
  const { source, destination } = files(); symlinkSync(source, source + ".link");
  expect(() => copyRegular(source + ".link", destination, () => {})).toThrow();
});

it("reports a file removed before capture without creating an empty copy", () => {
  const { source, destination } = files(); rmSync(source);
  const warning = vi.fn();
  expect(copyRegular(source, destination, warning)).toBeNull();
  expect(warning).toHaveBeenCalledWith("removed");
});
it("retains captured bytes when a file disappears before retry", () => {
  const { source, destination } = files(); const warning = vi.fn();
  once(() => { appendFileSync(source, "more"); rmSync(source); });
  expect(copyRegular(source, destination, warning)?.sha256).toBe(checksum(destination));
  expect(readFileSync(destination, "utf8")).toBe("original");
  expect(warning).toHaveBeenCalledWith("changed");
});
it("exports and validates an encrypted archive while a workspace file keeps growing", async () => {
  const { source } = files();
  const root = join(source, "..");
  const inode = statSync(source).ino;
  mutation.afterRead = (fd) => { if (fstatSync(fd).ino === inode) appendFileSync(source, "more"); };
  const exported = await createWorkspaceBackup(root, { password: "backup-live-files-test" });
  mutation.afterRead = undefined;
  expect(exported.summary.warnings.join(" ")).toContain("1 file(s) kept changing");
  const staged = await stageWorkspaceBackup(root, exported.path, { password: "backup-live-files-test" });
  const captured = readFileSync(join(root, ".backups", staged.id, "staged", "data", "source"), "utf8");
  expect(captured).toMatch(/^original(?:more)*$/);
  expect(readFileSync(source, "utf8").startsWith(captured)).toBe(true);
});
