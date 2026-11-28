// The real server mounts the Vault's bot routes ahead of its inline internal
// routes, and they answer nobody without a turn's own capability.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { removeTempDir, waitForExit } from "../testing/cleanup.ts";
import { freePortBlock } from "../testing/ports.ts";

const SERVER_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
let home: string;
let base: string;
let child: ChildProcess;
let stderr = "";

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "omb-vault-wiring-"));
  const dataDir = join(home, ".atomic-app");
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({
    instances: Object.fromEntries(["claude", "cursor", "openaiCompat", "qwen", "hermes", "pi"].map((id) => [id, { driver: "not-a-real-driver" }])),
  }));
  const port = await freePortBlock([0, 1]);
  base = `http://127.0.0.1:${port}`;
  const offlinePrelude = `data:text/javascript,${encodeURIComponent('globalThis.fetch = async () => new Response("offline fixture", { status: 503 });')}`;
  child = spawn(process.execPath, ["--import", offlinePrelude, join(SERVER_DIR, "index.ts")], {
    cwd: join(SERVER_DIR, ".."),
    env: {
      PATH: process.env.PATH,
      ...(process.env.PATHEXT ? { PATHEXT: process.env.PATHEXT } : {}),
      ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      HOME: home, USERPROFILE: home, OMB_DATA_DIR: dataDir,
      OMB_PORT: String(port), OMB_WEBHOOK_PORT: String(port + 1),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.resume();
  child.stderr?.on("data", (chunk) => { stderr = (stderr + chunk).slice(-16_384); });
  const deadline = Date.now() + 20_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`server exited: ${stderr}`);
    const health = await fetch(`${base}/api/health`).then((r) => r.json() as Promise<{ pid?: number }>, () => null);
    if (health?.pid === child.pid) break;
    if (Date.now() > deadline) throw new Error(`server did not start: ${stderr}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}, 30_000);

afterAll(async () => {
  if (child) await waitForExit(child, { signal: "SIGTERM" });
  if (home) await removeTempDir(home);
});

it("refuses the Vault bot routes without a turn capability, with a guessed token, and leaves owner routes closed", async () => {
  const keys = await fetch(`${base}/api/internal/vault/keys`);
  expect(keys.status).toBe(401);
  expect(await keys.json()).toEqual({ error: "Vault tools are available to a bot during its own turn only." });

  const guessed = await fetch(`${base}/api/internal/vault/request`, {
    method: "POST", headers: { authorization: "Bearer not-a-capability", "content-type": "application/json" },
    body: JSON.stringify({ item_id: "00000000-0000-4000-8000-000000000001", url: "https://api.example/" }),
  });
  expect(guessed.status).toBe(401);

  expect((await fetch(`${base}/api/vault`)).status).toBe(403);
});
