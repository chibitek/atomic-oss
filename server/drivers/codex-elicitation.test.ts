// MCP elicitation on Codex bots: a configured server (Addigy-shaped) asking
// the person to confirm a write, played by the TEST-ONLY fake app-server
// (server/testing/fake-codex-app-server.ts, mode mcp-form with FAKE_CODEX_FORM).
import { chmodSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ProviderInstance, SendTurnInput } from "../contracts.ts";
import { removeTempDir } from "../testing/cleanup.ts";
import { recordEvents, type EventRecorder } from "../testing/events.ts";
import { CodexDriver } from "./codex.ts";
import { codexServerConfirm } from "./codex-elicitation.ts";

const FAKE_CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "testing", "fake-codex-app-server.ts");
const ADDIGY: NonNullable<SendTurnInput["integrations"]> = {
  custom: { addigy: { type: "http", url: "https://addigy.test/mcp", headers: { "x-api-key": "test-only" } } },
};
const confirmForm = (requestedSchema: unknown) => JSON.stringify({
  serverName: "addigy",
  mode: "form",
  message: "Delete policy p1? This cannot be undone.",
  requestedSchema,
});

describe("Codex bots answer a configured server's confirmation (fake app-server, test only)", () => {
  let instance: ProviderInstance;
  let recorder: EventRecorder;
  let scratch: string;
  let dump: string;

  beforeEach(async () => {
    chmodSync(FAKE_CLI, 0o755);
    scratch = mkdtempSync(join(tmpdir(), "omb-codex-elicit-"));
    dump = join(scratch, "dump.json");
    process.env.FAKE_CODEX_MODE = "mcp-form";
    process.env.FAKE_CODEX_DUMP = dump;
    instance = await CodexDriver.create({ instanceId: "codex-elicit", displayName: "Codex Elicit", environment: {}, enabled: true, config: { cli: FAKE_CLI, fullAuto: false } });
    recorder = recordEvents(instance.adapter);
  });

  afterEach(async () => {
    delete process.env.FAKE_CODEX_MODE;
    delete process.env.FAKE_CODEX_DUMP;
    delete process.env.FAKE_CODEX_FORM;
    recorder?.stop();
    await instance?.dispose();
    await removeTempDir(scratch);
  });

  it("asks the person even in Full Access, and returns accept", async () => {
    process.env.FAKE_CODEX_FORM = confirmForm({ type: "object", properties: {} });
    await instance.adapter.sendTurn({ threadId: "t-confirm", text: "delete policy p1", approvalMode: "full", integrations: ADDIGY });
    const opened = await recorder.until((e) => e.type === "request.opened");
    expect(opened).toMatchObject({
      requestType: "permission",
      tool: "mcp_elicitation__addigy",
      summary: "addigy asks: Delete policy p1? This cannot be undone.",
      requiresExplicitApproval: true,
    });
    await instance.adapter.respondToRequest("t-confirm", opened.requestId!, { behavior: "allow" });
    await recorder.until((e) => e.type === "turn.completed");
    expect(JSON.parse(readFileSync(dump, "utf8")).decision).toEqual({ action: "accept", content: {} });
  });

  it("returns decline when the person refuses", async () => {
    process.env.FAKE_CODEX_FORM = confirmForm({ type: "object", properties: { confirm: { type: "boolean" } }, required: ["confirm"] });
    await instance.adapter.sendTurn({ threadId: "t-confirm-no", text: "delete policy p1", integrations: ADDIGY });
    const opened = await recorder.until((e) => e.type === "request.opened");
    await instance.adapter.respondToRequest("t-confirm-no", opened.requestId!, { behavior: "deny" });
    await recorder.until((e) => e.type === "turn.completed");
    expect(JSON.parse(readFileSync(dump, "utf8")).decision).toEqual({ action: "decline" });
  });
});

describe("codexServerConfirm", () => {
  const servers = new Map([["addigy", "addigy"]]);
  it("is only for a configured server's plain confirmation", () => {
    expect(codexServerConfirm({ serverName: "addigy", mode: "form", message: "Erase?", requestedSchema: { type: "object", properties: { ok: { type: "boolean" } } } }, servers))
      .toEqual({ message: "Erase?", content: { ok: true } });
    expect(codexServerConfirm({ serverName: "other", mode: "form", message: "Erase?" }, servers)).toBeNull();
    expect(codexServerConfirm({ serverName: "addigy", mode: "form", message: "Key?", requestedSchema: { type: "object", properties: { key: { type: "string" } } } }, servers)).toBeNull();
  });
});
