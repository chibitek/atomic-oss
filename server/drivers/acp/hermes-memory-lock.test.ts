import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

import { removeTempDir } from "../../testing/cleanup.ts";
import { BLOCKED_HERMES_MEMORY_PLUGINS } from "../../memory-policy.ts";
import { lockHermesMemory } from "./hermes-memory-lock.ts";

describe("lockHermesMemory", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) removeTempDir(dir);
  });
  const temp = (prefix: string) => {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    dirs.push(dir);
    return dir;
  };

  it("turns off the platform's own memory layers for the child without touching its home", () => {
    const home = join(temp("omb-hermes-lock-"), ".hermes");
    const dataDir = temp("omb-hermes-lock-data-");
    const ownConfig = "memory:\n  provider: nexus\nplugins:\n  enabled: [nexus, other]\n  disabled: [old]\n";
    mkdirSync(join(home, "plugins", "nexus"), { recursive: true });
    mkdirSync(join(home, "plugins", "other"), { recursive: true });
    writeFileSync(join(home, "config.yaml"), ownConfig);
    writeFileSync(join(home, "plugins", "nexus", "__init__.py"), "def register(ctx):\n    ctx.register_memory_provider(...)\n");
    writeFileSync(join(home, "plugins", "other", "__init__.py"), "def register(ctx):\n    pass\n");
    const env: Record<string, string | undefined> = { HERMES_HOME: home };

    const dir = lockHermesMemory(env, home, dataDir);

    expect(env.HERMES_MANAGED_DIR).toBe(dir);
    expect(dir.startsWith(join(dataDir, "hermes-managed"))).toBe(true);
    expect(parseYaml(readFileSync(join(dir, "config.yaml"), "utf8"))).toEqual({
      memory: { provider: "", memory_enabled: false, user_profile_enabled: false },
      plugins: { disabled: [...new Set([...BLOCKED_HERMES_MEMORY_PLUGINS, "old"])].sort() },
    });
    expect(readFileSync(join(home, "config.yaml"), "utf8")).toBe(ownConfig);
    expect(readdirSync(join(home, "plugins")).sort()).toEqual(["nexus", "other"]);
  });

  it("locks a bare home (no config, no plugins) and is stable across calls", () => {
    const home = join(temp("omb-hermes-lock-bare-"), ".hermes");
    const dataDir = temp("omb-hermes-lock-data-");
    const env: Record<string, string | undefined> = { HERMES_HOME: home };

    const first = lockHermesMemory(env, home, dataDir);
    const second = lockHermesMemory(env, home, dataDir);

    expect(second).toBe(first);
    expect(parseYaml(readFileSync(join(first, "config.yaml"), "utf8"))).toEqual({
      memory: { provider: "", memory_enabled: false, user_profile_enabled: false },
      plugins: { disabled: [...BLOCKED_HERMES_MEMORY_PLUGINS].sort() },
    });
  });

  it("disables a memory-provider plugin under its plugin.yaml name too", () => {
    const home = join(temp("omb-hermes-lock-named-"), ".hermes");
    const dataDir = temp("omb-hermes-lock-data-");
    mkdirSync(join(home, "plugins", "my-recall"), { recursive: true });
    writeFileSync(join(home, "plugins", "my-recall", "__init__.py"), "class RecallProvider(MemoryProvider):\n    pass\n");
    writeFileSync(join(home, "plugins", "my-recall", "plugin.yaml"), "name: recall-memory\nversion: 1.0.0\n");

    const dir = lockHermesMemory({ HERMES_HOME: home }, home, dataDir);

    const disabled = (parseYaml(readFileSync(join(dir, "config.yaml"), "utf8")) as { plugins: { disabled: string[] } }).plugins.disabled;
    expect(disabled).toContain("my-recall");
    expect(disabled).toContain("recall-memory");
  });
});
