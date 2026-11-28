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

const home = mkdtempSync(join(tmpdir(), "omb-test-home-"));
process.env.HOME = home;
process.env.USERPROFILE = home;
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

// A test server whose fleet includes claude, grok or codex also gets
// atomic-engine, and `atomic` on a developer's PATH is the real Atomic Engine.
// Started in a throwaway home it has no saved Nexus or Mochii sign-in, so its
// bundled MCP servers open a browser OAuth consent on every run. Every test
// server copies PATH from here, so a stand-in `atomic` that is not an engine
// keeps them all where CI already is: Atomic Engine not installed.
if (process.platform !== "win32") {
  const bin = join(home, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "atomic"), "#!/bin/sh\nexit 127\n");
  chmodSync(join(bin, "atomic"), 0o755);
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
