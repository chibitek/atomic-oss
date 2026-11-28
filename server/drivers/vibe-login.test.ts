import { chmodSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { removeTempDir } from "../testing/cleanup.ts";
import { vibeSessionMode } from "./acp/vibe.ts";
import { mistralSignInLink, VibeLoginController, vibeSignedIn } from "./vibe-login.ts";

/** A stand-in for `vibe-acp` that answers the ACP calls the sign-in makes the
 * way mistral-vibe 3.0.2 does (vibe/acp/agent.py, vibe/acp/auth.py), and
 * marks itself signed in by writing <VIBE_HOME>/signed-in. */
const FAKE = `#!/usr/bin/env node
const { existsSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const home = process.env.VIBE_HOME;
const flag = join(home, "signed-in");
let buffer = "";
let delegated = false;
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
const fail = (id, message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32602, message } }) + "\\n");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let i;
  while ((i = buffer.indexOf("\\n")) >= 0) {
    const msg = JSON.parse(buffer.slice(0, i));
    buffer = buffer.slice(i + 1);
    const meta = (msg.params && msg.params._meta) || {};
    if (msg.method === "initialize") {
      delegated = msg.params.clientCapabilities._meta["browser-auth-delegated"] === true;
      reply(msg.id, { protocolVersion: 1, authMethods: [{ id: "browser-auth" }, ...(delegated ? [{ id: "browser-auth-delegated" }] : [])] });
    } else if (msg.method === "_auth/status") {
      reply(msg.id, { authenticated: existsSync(flag), authState: "signed_out" });
    } else if (msg.method === "authenticate" && meta.action === "start") {
      reply(msg.id, { _meta: { "browser-auth-delegated": {
        attemptId: "attempt-1", expiresAt: new Date(Date.now() + 600000).toISOString(),
        signInUrl: process.env.FAKE_SIGN_IN_URL || "https://console.mistral.ai/cli/sign-in?process=attempt-1",
      } } });
    } else if (msg.method === "authenticate" && meta.action === "complete") {
      if (process.env.FAKE_DENY) { fail(msg.id, "Browser sign-in was denied."); continue; }
      setTimeout(() => { writeFileSync(flag, "1"); reply(msg.id, { _meta: { "browser-auth-delegated": { attemptId: meta.attemptId, status: "completed" } } }); }, 50);
    } else if (msg.method === "_auth/signOut") {
      require("node:fs").rmSync(flag, { force: true });
      reply(msg.id, {});
    }
  }
});
`;

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await removeTempDir(dir);
});

function fake(extra: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "omb-vibe-"));
  dirs.push(dir);
  const cli = join(dir, "vibe-acp");
  writeFileSync(cli, FAKE);
  chmodSync(cli, 0o755);
  const env = { ...process.env, VIBE_HOME: dir, ...extra };
  const controller = new VibeLoginController({ cli: () => cli, environment: () => env, signedIn: () => vibeSignedIn(cli, env), timeoutMs: 10_000 });
  return { dir, cli, env, controller };
}

async function settle(controller: VibeLoginController, flowId: string) {
  for (let i = 0; i < 100; i += 1) {
    const status = await controller.get(flowId);
    if (status.phase !== "waiting") return status;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("sign-in never finished");
}

describe.skipIf(process.platform === "win32")("Mistral Vibe sign-in", () => {
  it("passes on only a Mistral page, never a look-alike or a page with credentials", () => {
    expect(mistralSignInLink("https://console.mistral.ai/cli/sign-in?process=1")).toBe("https://console.mistral.ai/cli/sign-in?process=1");
    for (const bad of ["http://console.mistral.ai/x", "https://mistral.ai.evil.test/x", "https://user:pw@console.mistral.ai/x",
      "https://console.mistral.ai/x#token", "https://console.mistral.ai:8443/x", "javascript:alert(1)", 42]) {
      expect(mistralSignInLink(bad), String(bad)).toBeNull();
    }
  });

  it("shows Vibe's Mistral page, then reads the sign-in from Vibe itself", async () => {
    const { dir, cli, env, controller } = fake();
    expect(await vibeSignedIn(cli, env)).toBe(false);
    const started = await controller.start();
    expect(started).toMatchObject({ phase: "waiting", authorizationUrl: "https://console.mistral.ai/cli/sign-in?process=attempt-1" });
    expect(started.userCode).toBeUndefined();
    const done = await settle(controller, started.flowId!);
    expect(done.phase).toBe("succeeded");
    expect(existsSync(join(dir, "signed-in"))).toBe(true);
    // A second click never replaces a working sign-in.
    expect((await controller.start()).phase).toBe("succeeded");
    await controller.signOut();
    expect(await vibeSignedIn(cli, env)).toBe(false);
  });

  it("refuses a sign-in page that is not Mistral's, and says plainly when the person declines", async () => {
    const offsite = fake({ FAKE_SIGN_IN_URL: "https://evil.test/sign-in" });
    await expect(offsite.controller.start()).rejects.toThrow(/did not return a Mistral sign-in page/);
    const denied = fake({ FAKE_DENY: "1" });
    const started = await denied.controller.start();
    expect((await settle(denied.controller, started.flowId!))).toMatchObject({ phase: "failed", message: expect.stringMatching(/declined/) });
  });

  it("maps each approval level to Vibe's own agent mode, never carrying a looser one into Ask", () => {
    expect(vibeSessionMode(true, "full")).toBe("auto-approve");
    expect(vibeSessionMode(false, "auto")).toBe("smart-approve");
    expect(vibeSessionMode(false, "edits")).toBe("accept-edits");
    expect(vibeSessionMode(false, "ask")).toBe("ask");
    expect(vibeSessionMode(false, undefined)).toBe("ask");
  });
});
