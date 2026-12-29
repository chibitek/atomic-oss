// What an ACP engine's file tools (fs/read_text_file, shown by engines as
// client_view_file or view_file) may reach, end to end through the driver and
// the scripted fake CLI. The path rules themselves are in client-path.test.ts.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ensureDirs } from "../../config.ts";
import type { ProviderInstance, SendTurnInput } from "../../contracts.ts";
import { removeTempDir } from "../../testing/cleanup.ts";
import { recordEvents } from "../../testing/events.ts";
import { createAcpDriver, type AcpSupport } from "./core.ts";

const FAKE_CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "testing", "fake-acp-fs-cli.ts");

const FILE_TOOLS_SUPPORT: AcpSupport = {
  driverKind: "antigravityAgent", // a driver kind that has Full access
  displayName: "Client Files Test",
  models: { default: "m-one", options: [{ id: "m-one", label: "One" }] },
  defaultCli: "fake-client-files",
  nativeSource: "test.acp",
  loginNote: "never reached",
  spawnArgs: () => [],
  pickAuthMethod: () => null,
  authFailure: "continue",
  isAuthenticated: () => true,
  clientFileSystem: true,
};
const Driver = createAcpDriver(FILE_TOOLS_SUPPORT);

describe("ACP client file tools follow the turn's permission", () => {
  let scratch: string;
  let work: string;
  let repo: string;
  let notes: string;
  let instance: ProviderInstance | undefined;

  beforeEach(() => {
    ensureDirs();
    chmodSync(FAKE_CLI, 0o755);
    scratch = mkdtempSync(join(tmpdir(), "omb-acp-client-files-"));
    work = join(scratch, "task-scratch");
    repo = join(scratch, "repos", "atomic");
    notes = join(scratch, "PAW", "notes.md");
    mkdirSync(work, { recursive: true });
    mkdirSync(repo, { recursive: true });
    mkdirSync(dirname(notes), { recursive: true });
    writeFileSync(notes, "private notes");
    writeFileSync(join(repo, "README.md"), "linked repo readme");
  });
  afterEach(async () => {
    await instance?.dispose();
    instance = undefined;
    await removeTempDir(scratch);
  });

  /** One turn in which the agent asks the client to read `target`; what the client answered. */
  const readThrough = async (target: string, turn: Partial<SendTurnInput> = {}) => {
    const result = join(scratch, "fs-result.json");
    instance = await Driver.create({
      instanceId: "client-files-test", displayName: "Client files", enabled: true,
      environment: { HOME: scratch, FAKE_ACP_FS_READ: target, FAKE_ACP_FS_RESULT: result },
      config: { cli: FAKE_CLI, fullAuto: false },
    });
    const recorder = recordEvents(instance.adapter);
    await instance.adapter.sendTurn({ threadId: "t-client-files", text: "read it", cwd: work, ...turn });
    expect(await recorder.until((e) => e.type === "turn.completed")).toMatchObject({ ok: true });
    recorder.stop();
    return JSON.parse(readFileSync(result, "utf8")) as { content?: string; error?: string };
  };

  it("reads a folder linked to the thread, beside the working folder", async () => {
    expect(await readThrough(join(repo, "README.md"), { additionalDirs: [repo] })).toEqual({ content: "linked repo readme" });
  });

  it("refuses a folder outside them unless the bot is on Full access, and says how to widen it", async () => {
    const refused = await readThrough(notes);
    expect(refused.error).toMatch(/outside the session workspace.*Full access.*link the folder/s);
  });

  it("reads anywhere on Full access, the reach its shell tool already has", async () => {
    expect(await readThrough(notes, { approvalMode: "full" })).toEqual({ content: "private notes" });
  });
});
