// MCP elicitation on Claude bots, against a TEST-ONLY fake CLI that forwards
// a configured server's confirmation the way Claude Code 2.1.270 does
// (server/testing/fake-claude-elicit-cli.ts). Nothing real is reached.
import { chmodSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { autoVerdict } from "../auto-approve.ts";
import { ensureDirs } from "../config.ts";
import type { ProviderInstance } from "../contracts.ts";
import { removeTempDir } from "../testing/cleanup.ts";
import { recordEvents, type EventRecorder } from "../testing/events.ts";
import { ClaudeDriver, type ClaudeConfig } from "./claude.ts";
import { createClaudeElicitations } from "./claude-elicitation.ts";

const FAKE_CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "testing", "fake-claude-elicit-cli.ts");

describe("Claude bots answer an MCP server's confirmation (fake CLI, test only)", () => {
  let instance: ProviderInstance;
  let recorder: EventRecorder;
  let scratch: string;
  let dump: string;

  const create = async (permissionMode: ClaudeConfig["permissionMode"] = "acceptEdits") => {
    instance = await ClaudeDriver.create({
      instanceId: "claude-elicit-test",
      displayName: "Claude Elicit Test",
      environment: {},
      enabled: true,
      config: { cli: FAKE_CLI, permissionMode },
    });
    recorder = recordEvents(instance.adapter);
  };
  const lastAnswer = () => JSON.parse(readFileSync(dump, "utf8").trim().split("\n").at(-1)!);

  beforeEach(() => {
    ensureDirs();
    chmodSync(FAKE_CLI, 0o755);
    scratch = mkdtempSync(join(tmpdir(), "omb-claude-elicit-"));
    dump = join(scratch, "elicit.jsonl");
    process.env.FAKE_CLAUDE_ELICIT_DUMP = dump;
  });

  afterEach(async () => {
    delete process.env.FAKE_CLAUDE_ELICIT_DUMP;
    delete process.env.FAKE_CLAUDE_ELICIT_SCHEMA;
    recorder?.stop();
    await instance?.dispose();
    await removeTempDir(scratch);
  });

  it("shows the write confirm prompt on a card only a person answers, and returns accept", async () => {
    await create("bypassPermissions");
    await instance.adapter.sendTurn({ threadId: "t-elicit", text: "delete policy p1" });
    const opened = await recorder.until((e) => e.type === "request.opened");
    expect(opened).toMatchObject({
      requestType: "permission",
      tool: "mcp_elicitation__addigy",
      summary: "addigy asks: Delete policy p1? This cannot be undone.",
      requiresExplicitApproval: true,
    });
    // no approval mode answers it for the person, Full and GOD MODE included
    const tool = (opened as { tool: string }).tool;
    expect(autoVerdict("full", tool).approve).toBeNull();
    expect(autoVerdict("auto", tool, { godMode: true }).approve).toBeNull();

    expect(await instance.adapter.respondToRequest("t-elicit", opened.requestId!, { behavior: "allow" })).toBe("allowed-once");
    await recorder.until((e) => e.type === "turn.completed");
    const frame = lastAnswer();
    expect(frame).toMatchObject({ type: "control_response", response: { subtype: "success", response: { action: "accept", content: {} } } });
    expect(frame.response.request_id).toMatch(/^elicit-/);
    expect(recorder.events.find((e) => e.type === "request.resolved")).toMatchObject({ requestId: opened.requestId, behavior: "allow", source: "user" });
  });

  it("returns decline when the person says no", async () => {
    await create();
    await instance.adapter.sendTurn({ threadId: "t-elicit-no", text: "delete policy p1" });
    const opened = await recorder.until((e) => e.type === "request.opened");
    expect(await instance.adapter.respondToRequest("t-elicit-no", opened.requestId!, { behavior: "deny" })).toBe("rejected");
    await recorder.until((e) => e.type === "turn.completed");
    expect(lastAnswer().response.response).toEqual({ action: "decline" });
  });

  it("answers cancel, with no card, for a form the person would have to fill in", async () => {
    process.env.FAKE_CLAUDE_ELICIT_SCHEMA = JSON.stringify({ type: "object", properties: { reason: { type: "string" } }, required: ["reason"] });
    await create();
    await instance.adapter.sendTurn({ threadId: "t-elicit-form", text: "delete policy p1" });
    await recorder.until((e) => e.type === "turn.completed");
    expect(recorder.events.some((e) => e.type === "request.opened")).toBe(false);
    expect(lastAnswer().response.response).toEqual({ action: "cancel" });
    rmSync(dump);
  });
});

type Written = { response: { request_id?: string; response: unknown } };
type Opened = { requestId: string };

describe("createClaudeElicitations", () => {
  const base = (threadId: string, turnId: string) => ({ eventId: "e", provider: "claudeAgent" as const, threadId, turnId, createdAt: "now" });
  const frame = { type: "control_request", request_id: "c1", request: { subtype: "elicitation", mcp_server_name: "addigy", message: "Erase device?", requested_schema: { type: "object", properties: { confirm: { type: "boolean" } } } } };

  it("goes back as cancel on timeout or when the session ends, never as a no", async () => {
    const events: unknown[] = [];
    const written: Written[] = [];
    const elicitations = createClaudeElicitations({ emit: (event) => events.push(event), base: base as never, timeoutMs: 20 });
    expect(elicitations.handle(frame, { threadId: "t1", turnId: "u1", closing: false, write: (f) => written.push(f as Written) })).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(written[0]!.response.response).toEqual({ action: "cancel" });
    expect(events.at(-1)).toMatchObject({ type: "request.resolved", source: "timeout" });

    const long = createClaudeElicitations({ emit: (event) => events.push(event), base: base as never });
    long.handle({ ...frame, request_id: "c2" }, { threadId: "t1", turnId: "u1", closing: false, write: (f) => written.push(f as Written) });
    long.endThread("t1");
    expect(written[1]!.response).toMatchObject({ request_id: "c2", response: { action: "cancel" } });
  });

  it("answers a yes/no field with yes on allow, and only on its own thread", () => {
    const written: Written[] = [];
    const events: Opened[] = [];
    const elicitations = createClaudeElicitations({ emit: (event) => events.push(event as unknown as Opened), base: base as never });
    elicitations.handle(frame, { threadId: "t1", turnId: "u1", closing: false, write: (f) => written.push(f as Written) });
    const id = events[0]!.requestId;
    expect(elicitations.respond("t2", id, { behavior: "allow" })).toBe("unavailable");
    expect(elicitations.respond("t1", id, { behavior: "allow" })).toBe("allowed-once");
    expect(written[0]!.response.response).toEqual({ action: "accept", content: { confirm: true } });
    expect(elicitations.respond("t1", id, { behavior: "allow" })).toBeNull();
    expect(elicitations.handle({ type: "control_request", request_id: "x", request: { subtype: "can_use_tool" } }, { threadId: "t1", turnId: "u1", closing: false, write: () => {} })).toBe(false);
  });
});
