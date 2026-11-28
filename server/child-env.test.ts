// What a process the harness does not own may inherit: the helper's rules,
// then the same rules through a real gate and a real terminal.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { childEnv, isHarnessInternalEnv, withoutHarnessSecrets } from "./child-env.ts";
import { CONTROL_PLANE_ENV, PROVIDER_CREDENTIAL_ENV, WORKSPACE_CREDENTIAL_ENV } from "./config.ts";
import { removeTempDir } from "./testing/cleanup.ts";
import { sizedShell, TerminalRegistry, type TerminalEvent } from "./terminal.ts";

const HARNESS = {
  OMB_CONTROL_TOKEN: "t",
  OMB_TOKEN: "t",
  OMB_COMMS_TOKEN_FILE: "/x/comms",
  OMB_HOOK_TOKEN_FILE: "/x/hook",
  ATOMIC_ASSISTANT_TOKEN_FILE: "/x/assistant",
  ATOMIC_STIKI_ACCESS_TOKEN: "t",
  ATOMIC_ROOMS_KEY: "k",
  OMB_MCP_SECRET_STORE: "/x/store",
  OMB_TEST_INTERNAL_CAPABILITY_KEY: "k",
  OMB_CLOUD_READY_TOKEN: "t",
  OMB_CLOUD_BOOTSTRAP: "{}",
  OMB_MCP_HEADER_DOCS_0: "v",
  OMB_USER_DATA: "/x/data",
  OPENMAUSBOT_COMPANY_API_KEY: "k",
};
const PERSON = {
  PATH: "/usr/bin",
  HOME: "/home/p",
  GITHUB_TOKEN: "gh",
  AWS_PROFILE: "dev",
  AWS_SECRET_ACCESS_KEY: "aws",
  HTTPS_PROXY: "http://proxy",
  OMB_CONTROL_URL: "http://127.0.0.1:1",
  OMB_CLOUDFLARED_PATH: "/usr/bin/cloudflared",
};

describe("childEnv", () => {
  it("drops harness secrets and provider keys, keeps the person's shell environment", () => {
    const env = childEnv({ ...HARNESS, ...PERSON, ANTHROPIC_API_KEY: "a", OPENAI_API_KEY: "o", XAI_API_KEY: "x", BOX_TOKEN: "b" });
    expect(env).toEqual(PERSON);
  });

  it("removes every credential name config.ts knows about", () => {
    const names = [...WORKSPACE_CREDENTIAL_ENV, ...PROVIDER_CREDENTIAL_ENV, ...CONTROL_PLANE_ENV];
    const env = childEnv(Object.fromEntries(names.map((name) => [name, "v"])));
    expect(Object.keys(env)).toEqual([]);
  });

  it("lets the server's own configured env win, even for a denied name", () => {
    const env = childEnv({ OPENAI_API_KEY: "harness", OMB_TOKEN: "harness", PATH: "/usr/bin" }, { OPENAI_API_KEY: "mine", OMB_TOKEN: "mine", PATH: "/opt/bin" });
    expect(env).toEqual({ OPENAI_API_KEY: "mine", OMB_TOKEN: "mine", PATH: "/opt/bin" });
  });

  it("compares names case-insensitively and leaves the input alone", () => {
    const base = { omb_control_token: "t", Anthropic_Api_Key: "a", Path: "C:\\bin" };
    expect(childEnv(base)).toEqual({ Path: "C:\\bin" });
    expect(Object.keys(base)).toHaveLength(3);
    expect(isHarnessInternalEnv("OMB_CLOUDFLARED_PATH")).toBe(false);
  });
});

describe("withoutHarnessSecrets (the person's own terminal)", () => {
  it("drops harness secrets but keeps provider keys", () => {
    const env = withoutHarnessSecrets({ ...HARNESS, ...PERSON, ANTHROPIC_API_KEY: "a", OPENAI_API_KEY: "o" });
    expect(env).toEqual({ ...PERSON, ANTHROPIC_API_KEY: "a", OPENAI_API_KEY: "o" });
  });
});

const ENV_UPSTREAM = `
const { createInterface } = require("node:readline");
createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: JSON.stringify(Object.fromEntries(["OMB_CONTROL_TOKEN", "OMB_HOOK_TOKEN_FILE", "ANTHROPIC_API_KEY", "OMB_GATE_UPSTREAM", "GITHUB_TOKEN", "OPENAI_API_KEY", "PATH"].map((k) => [k, process.env[k] ?? null]))) }] } }) + "\\n");
});
`;

describe("spawn sites", () => {
  let scratch: string | undefined;
  let gate: ChildProcessWithoutNullStreams | undefined;
  const saved = { ...process.env };

  afterEach(async () => {
    gate?.kill();
    gate = undefined;
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    if (scratch) await removeTempDir(scratch);
    scratch = undefined;
  });

  it("the MCP gate hands its upstream server a cleaned environment", async () => {
    scratch = mkdtempSync(join(tmpdir(), "omb-child-env-"));
    const upstreamJs = join(scratch, "upstream.cjs");
    writeFileSync(upstreamJs, ENV_UPSTREAM);
    gate = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", join(dirname(fileURLToPath(import.meta.url)), "mcp-gate.ts")], {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        OMB_CONTROL_TOKEN: "harness-control",
        OMB_HOOK_TOKEN_FILE: "/x/hook",
        ANTHROPIC_API_KEY: "harness-anthropic",
        OPENAI_API_KEY: "harness-openai",
        GITHUB_TOKEN: "person-github",
        OMB_GATE_NAME: "shop",
        OMB_GATE_SPILL_DIR: join(scratch, "spill"),
        OMB_GATE_UPSTREAM: JSON.stringify({ command: process.execPath, args: [upstreamJs], env: { OPENAI_API_KEY: "configured-for-this-server" } }),
      },
    }) as ChildProcessWithoutNullStreams;
    const line = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no frame from the gate")), 15_000);
      createInterface({ input: gate!.stdout }).once("line", (text) => {
        clearTimeout(timer);
        resolve(text);
      });
    });
    gate.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "env", arguments: {} } })}\n`);
    const seen = JSON.parse(JSON.parse(await line).result.content[0].text) as Record<string, string | null>;

    expect(seen.OMB_CONTROL_TOKEN).toBeNull();
    expect(seen.OMB_HOOK_TOKEN_FILE).toBeNull();
    expect(seen.ANTHROPIC_API_KEY).toBeNull();
    expect(seen.OMB_GATE_UPSTREAM).toBeNull();
    expect(seen.GITHUB_TOKEN).toBe("person-github");
    expect(seen.OPENAI_API_KEY).toBe("configured-for-this-server");
    expect(seen.PATH).toBe(process.env.PATH);
  });

  it.skipIf(process.platform !== "darwin" && process.platform !== "linux")("the terminal drops harness secrets and keeps provider keys", async () => {
    process.env.OMB_CONTROL_TOKEN = "harness-control";
    process.env.ANTHROPIC_API_KEY = "person-anthropic";
    const registry = new TerminalRegistry();
    const session = registry.open({ command: "sh", args: sizedShell(80, 12, "sh").slice(1), cols: 80, rows: 12, label: "test", env: { OMB_HOOK_TOKEN_FILE: "/x/hook" } }, "desktop");
    let text = "";
    let exited = false;
    session.subscribe((event: TerminalEvent) => {
      if (event.type === "output") text += event.data;
      else exited = true;
    });
    session.write('echo "c=[$OMB_CONTROL_TOKEN] h=[$OMB_HOOK_TOKEN_FILE] a=[$ANTHROPIC_API_KEY]"; exit\n');
    const deadline = Date.now() + 8000;
    while (!exited && Date.now() < deadline) await new Promise((done) => setTimeout(done, 50));

    expect(text).toContain("c=[] h=[] a=[person-anthropic]");
  });
});
