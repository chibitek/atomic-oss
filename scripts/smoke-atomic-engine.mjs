// Install Atomic Engine the way the app does and start `atomic acp`:
// server/atomic-engine-runtime.ts downloads the pinned package for this OS
// from the update feed, checks its size and SHA-512, unpacks it and starts it
// once; then the custom ACP driver's own launch (atomicEngineLaunch) runs
// through the spawn helper (server/procs.ts spawnCli) and must answer an ACP
// `initialize`. Used by the Windows and macOS CI; exits non-zero on failure.
//
//   node scripts/smoke-atomic-engine.mjs
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

// A data folder with a space and parentheses, like a real profile path can have.
const data = mkdtempSync(join(tmpdir(), "Atomic engine (smoke) "));
process.env.OMB_DATA_DIR = data;
const home = join(data, "home");

const { atomicEngineAsset } = await import("../server/atomic-engine-release.ts");
const { installAtomicEngine, managedAtomicEngine } = await import("../server/atomic-engine-runtime.ts");
const { atomicEngineLaunch } = await import("../server/drivers/acp/custom.ts");
const { killCliTree, spawnCli } = await import("../server/procs.ts");

let failed = false;
try {
  const asset = atomicEngineAsset();
  if (!asset) throw new Error(`no Atomic Engine package is pinned for ${process.platform}-${process.arch}`);
  console.log(`installing Atomic Engine ${asset.version} (${asset.platform}, ${asset.bytes} bytes) from ${asset.url}`);
  const started = Date.now();
  const installed = await installAtomicEngine({ baseDir: data });
  console.log(`installed in ${Math.round((Date.now() - started) / 1000)}s at ${installed.root}`);
  if (!managedAtomicEngine(data)) throw new Error("the install is not complete");

  // The driver's launch: the person has no `atomic` of their own here.
  const launch = atomicEngineLaunch("atomic-engine", "atomic acp", { managed: () => managedAtomicEngine(data), onPath: () => false });
  if (!launch) throw new Error("the custom ACP driver did not pick the managed Atomic Engine");
  const env = { ...process.env, HOME: home, USERPROFILE: home, HERMES_HOME: join(home, ".atomic") };
  const child = spawnCli(launch.command, [...launch.args, "acp"], { env, stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const answer = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ACP answer within 120s\n${stderr.slice(-2000)}`)), 120_000);
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`atomic acp exited ${code}\n${stderr.slice(-2000)}`)); });
    createInterface({ input: child.stdout }).on("line", (line) => {
      try {
        const message = JSON.parse(line);
        if (message.id === 1) { clearTimeout(timer); resolve(message); }
      } catch { /* not a frame */ }
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } })}\n`);
  });
  await killCliTree(child);
  if (!answer.result?.agentInfo) throw new Error(`unexpected initialize answer: ${JSON.stringify(answer).slice(0, 400)}`);
  console.log(`atomic acp answered initialize: ${answer.result.agentInfo.title ?? answer.result.agentInfo.name} ${answer.result.agentInfo.version}`);
  console.log(`started with: ${launch.command} ${[...launch.args, "acp"].join(" ")}`);
} catch (error) {
  failed = true;
  console.error(`::error::Atomic Engine smoke failed: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  try { rmSync(data, { recursive: true, force: true, maxRetries: 5 }); } catch { /* a just-stopped engine can hold a file briefly */ }
}
process.exit(failed ? 1 : 0);
