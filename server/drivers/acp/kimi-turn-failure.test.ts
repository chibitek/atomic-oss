// Kimi answers end_turn with no content when its provider refused the turn,
// and keeps the reason in the session's log: Atomic reports that reason
// instead of "ended the turn with no reply, image, or tool result".
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ensureDirs } from "../../config.ts";
import type { ProviderInstance } from "../../contracts.ts";
import { removeTempDir } from "../../testing/cleanup.ts";
import { recordEvents } from "../../testing/events.ts";
import { awaitKimiTurnFailure, kimiTurnFailure } from "./kimi-turn-failure.ts";
import { KimiAgentDriver } from "./kimi.ts";

const FAKE_CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "testing", "fake-acp-cli.ts");
const REFUSAL = "403 Your current subscription does not have access to Kimi Code right now. Upgrade your plan to keep coding with Kimi Code: https://www.kimi.com/code/#pricing";

/** A failed-turn record as kimi-code writes it (its log of 2026-11-22). */
const record = (at: number, message: string) =>
  `${new Date(at).toISOString()} WARN  acp: turn ended with failed reason  error=${JSON.stringify(JSON.stringify({
    code: "provider.api_error", message, name: "APIStatusError", details: { statusCode: 403, requestId: null, turnId: 0 }, retryable: false,
  }))}`;

describe("Kimi's reason for an empty turn", () => {
  let root: string;
  const writeLog = (sessionId: string, lines: string[]) => {
    const logs = join(root, "sessions", "wd_0bbb9c29_ed46f41a5cf4", sessionId, "logs");
    mkdirSync(logs, { recursive: true });
    writeFileSync(join(logs, "kimi-code.log"), `${lines.join("\n")}\n`);
  };

  beforeEach(() => {
    ensureDirs();
    chmodSync(FAKE_CLI, 0o755);
    root = mkdtempSync(join(tmpdir(), "omb-kimi-failure-"));
  });

  afterEach(async () => {
    await removeTempDir(root);
  });

  it("reads the provider's message from the session's newest failed-turn record", () => {
    writeLog("session_a", [
      "2026-11-22T12:10:20.872Z INFO  llm request  turnStep=0.1",
      "2026-11-22T12:10:22.926Z ERROR turn failed  turnId=0",
      `  APIStatusError: ${REFUSAL}`,
      "    at runTurn (main.cjs:138610:23)",
      record(Date.parse("2026-11-22T12:10:22.928Z"), REFUSAL),
    ]);
    expect(kimiTurnFailure(root, "session_a", Date.parse("2026-11-22T12:10:20.000Z"))).toBe(REFUSAL);
  });

  it("ignores a record older than this turn, an unknown session, and an id that is not a folder name", () => {
    writeLog("session_b", [record(Date.parse("2026-11-22T12:00:00.000Z"), REFUSAL)]);
    expect(kimiTurnFailure(root, "session_b", Date.parse("2026-11-22T12:10:00.000Z"))).toBeUndefined();
    expect(kimiTurnFailure(root, "session_missing", 0)).toBeUndefined();
    expect(kimiTurnFailure(root, "../session_b", 0)).toBeUndefined();
    expect(kimiTurnFailure(join(root, "nowhere"), "session_b", 0)).toBeUndefined();
  });

  it("explains nothing from a record it cannot read", () => {
    writeLog("session_c", ['2026-11-22T12:10:22.928Z WARN  acp: turn ended with failed reason  error="not json"']);
    expect(kimiTurnFailure(root, "session_c", 0)).toBeUndefined();
  });

  it("waits for a record Kimi has not flushed yet", async () => {
    const since = Date.now();
    setTimeout(() => writeLog("session_d", [record(Date.now(), REFUSAL)]), 150);
    expect(await awaitKimiTurnFailure(root, "session_d", since, 3_000)).toBe(REFUSAL);
    expect(await awaitKimiTurnFailure(root, "session_missing", since, 50)).toBeUndefined();
  });

  describe("through the driver (fake CLI)", () => {
    let instance: ProviderInstance;

    afterEach(async () => {
      await instance?.dispose();
    });

    const emptyTurn = async () => {
      instance = await KimiAgentDriver.create({
        instanceId: "kimi-failure-test", displayName: "Kimi", enabled: true,
        environment: { HOME: root, KIMI_CODE_HOME: root, FAKE_ACP_MODE: "empty-reply" },
        config: { cli: FAKE_CLI, fullAuto: false },
      });
      const recorder = recordEvents(instance.adapter);
      await instance.adapter.sendTurn({ threadId: "t-kimi-empty", text: "go" });
      const done = await recorder.until((e) => e.type === "turn.completed");
      recorder.stop();
      return { done, errors: recorder.events.filter((e) => e.type === "runtime.error").map((e) => (e as { message: string }).message) };
    };

    it("reports the 403 Kimi logged instead of the generic empty-turn line", async () => {
      // the fake's session id; the record is dated after the prompt, as Kimi writes it when the turn ends
      writeLog("fake-acp-session", [record(Date.now() + 60_000, REFUSAL)]);
      const { done, errors } = await emptyTurn();
      expect(done).toMatchObject({ ok: false, stopReason: "empty_turn" });
      expect(errors).toEqual([`Kimi: ${REFUSAL}`]);
    });

    it("keeps the generic line when Kimi logged no failure", async () => {
      const { done, errors } = await emptyTurn();
      expect(done).toMatchObject({ ok: false, stopReason: "empty_turn" });
      expect(errors).toEqual(["kimiAgent ended the turn with no reply, image, or tool result"]);
    });
  });
});
