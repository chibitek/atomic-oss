// Mistral Vibe failed every turn with "Mistral Vibe is not installed" while
// installed and signed in: it offers no ACP authenticate method to pick, and
// the handshake treated that as a failed sign-in. These turns run against a
// stand-in for `vibe-acp` that answers the way mistral-vibe 3.0.2 does.
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ensureDirs } from "../../config.ts";
import type { ProviderInstance, RuntimeEvent } from "../../contracts.ts";
import { removeTempDir } from "../../testing/cleanup.ts";
import { recordEvents } from "../../testing/events.ts";
import { VibeAgentDriver } from "./vibe.ts";

/** Signed in when <VIBE_HOME>/signed-in exists. */
const FAKE = `#!/usr/bin/env node
const { existsSync } = require("node:fs");
const { join } = require("node:path");
const signedIn = () => existsSync(join(process.env.VIBE_HOME, "signed-in"));
let mode = "ask";
const options = () => [
  { id: "model", type: "select", currentValue: "mistral-medium-3.5", options: [{ value: "mistral-medium-3.5", name: "Mistral Medium 3.5" }] },
  { id: "mode", type: "select", currentValue: mode, options: [{ value: "ask", name: "Ask" }, { value: "auto-approve", name: "Auto approve" }] },
];
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let i;
  while ((i = buffer.indexOf("\\n")) >= 0) {
    const msg = JSON.parse(buffer.slice(0, i));
    buffer = buffer.slice(i + 1);
    const params = msg.params || {};
    if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1, authMethods: [{ id: "browser-auth" }] } });
    else if (msg.method === "_auth/status") send({ id: msg.id, result: { authenticated: signedIn() } });
    else if (msg.method === "session/new") send({ id: msg.id, result: { sessionId: "vibe-session", configOptions: options() } });
    else if (msg.method === "session/set_config_option") {
      if (params.configId === "mode") mode = params.value;
      send({ id: msg.id, result: { configOptions: options() } });
    } else if (msg.method === "session/prompt") {
      send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "bonjour" } } } });
      send({ id: msg.id, result: { stopReason: "end_turn" } });
    } else if (msg.id !== undefined) send({ id: msg.id, error: { code: -32601, message: "method not found" } });
  }
});
`;

describe.skipIf(process.platform === "win32")("Mistral Vibe turns", () => {
  let home: string;
  let instance: ProviderInstance;

  const run = async (cli: string) => {
    instance = await VibeAgentDriver.create({
      instanceId: `vibe-${home}`, displayName: "Mistral Vibe", enabled: true,
      environment: { HOME: home, VIBE_HOME: home }, config: { cli, fullAuto: false },
    });
    const recorder = recordEvents(instance.adapter);
    await instance.adapter.sendTurn({ threadId: "t-vibe", text: "salut" });
    const done = await recorder.until((e) => e.type === "turn.completed", 30_000);
    recorder.stop();
    return {
      done,
      errors: recorder.events.filter((e): e is Extract<RuntimeEvent, { type: "runtime.error" }> => e.type === "runtime.error"),
      reply: recorder.events.find((e): e is Extract<RuntimeEvent, { type: "item.completed"; itemType: "assistant_text" }> => e.type === "item.completed" && e.itemType === "assistant_text"),
    };
  };
  const fakeCli = () => {
    const cli = join(home, "vibe-acp");
    writeFileSync(cli, FAKE);
    chmodSync(cli, 0o755);
    return cli;
  };

  beforeEach(() => {
    ensureDirs();
    home = mkdtempSync(join(tmpdir(), "omb-vibe-turn-"));
  });

  afterEach(async () => {
    await instance?.dispose();
    await removeTempDir(home);
  });

  it("runs the turn when Vibe is installed and signed in", async () => {
    const cli = fakeCli();
    writeFileSync(join(home, "signed-in"), "1");
    const { done, errors, reply } = await run(cli);
    expect(errors).toEqual([]);
    expect(reply).toMatchObject({ text: "bonjour" });
    expect(done).toMatchObject({ ok: true });
  });

  it("says Vibe is not signed in, not that it is not installed, when it is signed out", async () => {
    const { done, errors } = await run(fakeCli());
    expect(done).toMatchObject({ ok: false, stopReason: "auth_required" });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ message: "Mistral Vibe is not signed in: choose Sign in with Mistral on its engine card", setup: true, failure: "auth_failed" });
  });

  it("says Vibe is not installed only when the command is missing", async () => {
    const { done, errors } = await run(join(home, "no-such-vibe-acp"));
    expect(done).toMatchObject({ ok: false });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ message: expect.stringContaining("isn't installed"), setup: true });
    expect(errors[0].message).not.toContain("signed in");
  });
});
