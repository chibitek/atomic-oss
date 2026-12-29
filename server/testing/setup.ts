// Vitest setup — every test file gets a throwaway home directory so
// DATA_DIR (~/.openmausbot) never touches the real one. os.homedir()
// reads HOME (POSIX) / USERPROFILE (Windows) at call time, and this file
// runs before any test module imports server/config.ts.
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, afterEach } from "vitest";

import { removeTempDir } from "./cleanup.ts";
import { leftoverTestProcesses, reap } from "./process-tree.ts";
import { sanitizeTestEnv } from "./hermetic-env.ts";

// No test may see the developer's real credentials: provider keys, tokens,
// cloud profiles, agent sockets. Product code legitimately falls back to
// process.env for keys (cli-setup.ts, config.ts), so a key exported in the
// developer's shell would otherwise flow into assertions and their diffs.
sanitizeTestEnv(process.env);

const home = mkdtempSync(join(tmpdir(), "omb-test-home-"));
process.env.HOME = home;
process.env.USERPROFILE = home;
// Config and data dirs follow HOME, never the developer's real ones.
process.env.XDG_CONFIG_HOME = join(home, ".config");
process.env.XDG_DATA_HOME = join(home, ".local", "share");
process.env.XDG_STATE_HOME = join(home, ".local", "state");
process.env.XDG_CACHE_HOME = join(home, ".cache");
// OMB_DATA_DIR is an intentional production override, but tests must never
// let it escape the throwaway home they are about to delete.
delete process.env.OMB_DATA_DIR;
// Do not let a developer's Hermes global config path leak into per-test homes.
delete process.env.HERMES_HOME;
// A suite started from inside an Atomic bot's shell inherits the running
// app's own driver environment. Each of these points product code at the
// real app (its port, its bundled Node and npm, its skills folder, a Claude
// profile) instead of the throwaway home above, so every test file drops
// them. Named one by one: tests set OMB_* variables of their own (OMB_UI_E2E,
// OMB_FIXTURE_*, OMB_MCP_CONFIG), so a blanket OMB_ wipe is not safe.
for (const name of [
  "OMB_PORT", "OMB_HOOK_URL", "OMB_HOOK_TOKEN_FILE", "OMB_HOOK_NODE", "OMB_HOOK_HELPER",
  "OMB_TOOL_CACHE", "OMB_DEFER_CONNECT", "OMB_CONTROL_URL", "OMB_CONTROL_TOKEN", "OMB_CONTROL_TOKEN_FILE",
  "OMB_RESOURCES_PATH", "OMB_STATIC_DIR", "OMB_SKILLS_DIR", "OMB_CREDENTIAL_STORE", "OMB_DESKTOP_PARENT",
  "OMB_RTK_COMMAND", "OMB_RTK_NODE", "OMB_RTK_HOOK", "OPENMAUSBOT_CUA_SDK_LIBRARY",
  "CLAUDE_CONFIG_DIR", "ANTHROPIC_CONFIG_DIR", "ELECTRON_RUN_AS_NODE", "NODE_AUTH_TOKEN",
]) delete process.env[name];
// The companion keeps its paired devices in its own directory, and resolves
// it from homedir() the same way — so the redirect above already covers it.
// Named explicitly all the same: the device tests delete this directory
// wholesale, and "it is safe because of a line in another file" is not the
// footing that delete should stand on.
process.env.OMB_COMPANION_DIR = join(home, ".openmausbot-companion");

// Product fleets acquire new default engines. Keep those defaults from
// probing a developer's installed CLIs (or opening their OAuth flows).
// Driver tests select their fixture binaries explicitly; every test server
// inherits these unavailable defaults through PATH.
if (process.platform !== "win32") {
  const bin = join(home, "bin");
  mkdirSync(bin, { recursive: true });
  for (const name of ["atomic", "claude", "codex", "grok", "kimi", "droid", "cursor-agent", "muse", "vibe", "vibe-acp", "qwen", "hermes", "pi", "agy", "gemini", "opencode"]) {
    writeFileSync(join(bin, name), "#!/bin/sh\nexit 127\n");
    chmodSync(join(bin, name), 0o755);
  }
  process.env.PATH = [bin, process.env.PATH].filter(Boolean).join(delimiter);
}
process.env.ATOMIC_BUNDLED_DEFAULTS = "0";

// Product code follows navigator.language, which makes English assertions
// depend on the developer or CI host locale. Keep the shared default stable;
// dedicated i18n tests explicitly select every translated pack they exercise.
Object.defineProperty(globalThis.navigator, "language", { value: "en", configurable: true });

// SQLite keeps the database file open for the lifetime of its handle.
// Windows will not remove a directory containing an open database, so close
// the per-test handle before the next test resets its throwaway data dir.
const { closeMessageDb } = await import("../message-db.ts");
afterEach(closeMessageDb);

// Windows holds a directory that is a live process's cwd, and a just-killed
// CLI lets go a beat after the kill call returns — see removeTempDir.
afterAll(async () => {
  closeMessageDb();
  await removeTempDir(home);
});

// Nothing a test file spawned may outlive it: a server it forgot to stop, or
// a fake CLI that server put in a process group of its own (procs.ts) and
// orphaned. Hooks run in reverse order, so this runs after the file's own
// afterAll hooks, even when a test failed or timed out, and before the temp
// home above is removed. Anything that survives SIGKILL fails the file.
afterAll(async () => {
  if (process.platform === "win32") return;
  const leftovers = leftoverTestProcesses();
  if (!leftovers.length) return;
  const survivors = await reap(leftovers);
  const ended = leftovers.filter((info) => !survivors.includes(info));
  if (ended.length) console.warn(`test cleanup ended ${ended.length} process(es) left running: ${ended.map((info) => `${info.pid} ${info.command.slice(0, 120)}`).join("; ")}`);
  if (survivors.length) throw new Error(`processes survived test cleanup: ${survivors.map((info) => `${info.pid} ${info.command.slice(0, 120)}`).join("; ")}`);
}, 15_000);
