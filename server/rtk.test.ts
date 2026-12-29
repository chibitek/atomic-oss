import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createPermissionBroker, rtkInputOnAllow } from "./drivers/claude.ts";
import { SERVER_ROOT, SPAWNED_PROXIES } from "./proxy-paths.ts";
import { commandHasPermissionRule, rtkRewrite, shellQuote, withoutRtkLauncher } from "./rtk-rewrite.ts";
import { rtkBinary, rtkLauncher, rtkLauncherScript, rtkLocalStatus } from "./rtk.ts";

const dirs: string[] = [];
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "omb-rtk-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A stand-in for `rtk rewrite`: git and cargo commands get an rtk form
 * (exit 3, as the real one answers when no allow rule matches), `danger`
 * is a deny (exit 2), anything else has none (exit 1). */
function fakeRtk(dir: string): string {
  const path = join(dir, "rtk launcher");
  writeFileSync(path, [
    "#!/bin/sh",
    '[ "$1" = rewrite ] || exit 9',
    'case "$2" in',
    '  git*|cargo*) printf "rtk %s" "$2"; exit 3 ;;',
    '  "cd src && git"*) printf "cd src && rtk %s" "${2#cd src && }"; exit 3 ;;',
    "  danger*) exit 2 ;;",
    "  *) exit 1 ;;",
    "esac",
    "",
  ].join("\n"));
  chmodSync(path, 0o755);
  return path;
}

// RTK is not offered on Windows (rtkBinary returns null there, see the
// per-platform block below), and its launcher and fake binary are sh scripts.
const posixIt = it.skipIf(process.platform === "win32");

describe("RTK rewrite", () => {
  posixIt("puts Atomic's launcher, by absolute path, where RTK put rtk", () => {
    const launcher = fakeRtk(scratch());
    expect(rtkRewrite(launcher, "git status")).toBe(`${shellQuote(launcher)} git status`);
    expect(rtkRewrite(launcher, "cd src && git log -5")).toBe(`cd src && ${shellQuote(launcher)} git log -5`);
  });

  it("leaves a command alone when RTK has no form for it, denies it, or it already names rtk", () => {
    const launcher = fakeRtk(scratch());
    expect(rtkRewrite(launcher, "echo hi")).toBeNull();
    expect(rtkRewrite(launcher, "danger zone")).toBeNull();
    expect(rtkRewrite(launcher, "git status; rtk gain")).toBeNull();
    expect(rtkRewrite(join(scratch(), "missing"), "git status")).toBeNull();
    expect(rtkRewrite(launcher, `git commit -m "${"x".repeat(9000)}"`)).toBeNull();
  });

  it("gives a person back the command the model wrote", () => {
    const launcher = "/data/rtk/bin/rtk";
    expect(withoutRtkLauncher(`${shellQuote(launcher)} git push origin main`, launcher)).toBe("git push origin main");
    expect(withoutRtkLauncher(`cd src && ${launcher} git log`, launcher)).toBe("cd src && git log");
    expect(withoutRtkLauncher("git push", launcher)).toBe("git push");
  });

  it("never rewrites a command a project or managed Claude permission rule names", () => {
    const dir = scratch();
    mkdirSync(join(dir, ".claude"));
    writeFileSync(join(dir, ".claude", "settings.json"), JSON.stringify({ permissions: { ask: ["Bash(git push:*)"], deny: ["Bash(rm -rf *)"], allow: ["Read"] } }));
    const files = [join(dir, ".claude", "settings.json"), join(dir, ".claude", "settings.local.json")];
    expect(commandHasPermissionRule("git push origin main", files)).toBe(true);
    expect(commandHasPermissionRule("cd x && git push", files)).toBe(true);
    expect(commandHasPermissionRule("rm -rf build", files)).toBe(true);
    expect(commandHasPermissionRule("git status", files)).toBe(false);
    expect(commandHasPermissionRule("git status", [join(dir, "none.json")])).toBe(false);
  });
});

describe("RTK launcher", () => {
  posixIt("keeps RTK's files in Atomic's folder and turns telemetry off", () => {
    const script = rtkLauncherScript("/Applications/Atomic.app/Contents/Resources/rtk/rtk", "/Users/x/.atomic-app/rtk");
    expect(script).toContain("unset RTK_TRUST_PROJECT_FILTERS RTK_TELEMETRY_URL RTK_TELEMETRY_TOKEN");
    expect(script).toContain("RTK_TELEMETRY_DISABLED=1");
    expect(script).toContain("RTK_DB_PATH='/Users/x/.atomic-app/rtk/history.db'");
    expect(script).toContain("RTK_RECALL_DB='/Users/x/.atomic-app/rtk/recall.db'");
    expect(script).toContain("RTK_TEE_DIR='/Users/x/.atomic-app/rtk/tee'");
    expect(script.trim().split("\n").at(-1)).toBe(`exec '/Applications/Atomic.app/Contents/Resources/rtk/rtk' "$@"`);
  });

  posixIt("is written only when this build has the RTK program", () => {
    const dir = scratch();
    expect(rtkBinary({ OMB_RTK_BINARY: join(dir, "missing") }, join(dir, "server"))).toBeNull();
    const binary = fakeRtk(dir);
    const launcher = rtkLauncher({ OMB_RTK_BINARY: binary }, join(dir, "data"))!;
    expect(launcher).toBe(join(dir, "data", "bin", "rtk"));
    expect(readFileSync(launcher, "utf8")).toBe(rtkLauncherScript(binary, join(dir, "data")));
  });

  const built = join(SERVER_ROOT, "..", "dist-native", "rtk", `darwin-${process.arch}`, "rtk");
  it.skipIf(!existsSync(built))("runs the pinned build: rewrites git status and records history in Atomic's folder", () => {
    const dir = scratch();
    const launcher = rtkLauncher({ OMB_RTK_BINARY: built }, join(dir, "rtk"))!;
    expect(spawnSync(launcher, ["--version"], { encoding: "utf8" }).stdout.trim()).toBe("rtk 0.50.0");
    expect(rtkRewrite(launcher, "git status")).toBe(`${shellQuote(launcher)} git status`);
    const run = spawnSync("/bin/sh", ["-c", rtkRewrite(launcher, "git status")!], { cwd: SERVER_ROOT, encoding: "utf8" });
    expect(run.status).toBe(0);
    expect(existsSync(join(dir, "rtk", "history.db"))).toBe(true);
  });
});

describe("RTK approvals see the original command", () => {
  posixIt("rewrites only an allowed shell command, after the approval", () => {
    const launcher = fakeRtk(scratch());
    const ask = { tool: "Bash", input: { command: "git push origin main", description: "push" } };
    expect(rtkInputOnAllow(ask, { command: launcher }, undefined)).toEqual({ command: `${shellQuote(launcher)} git push origin main`, description: "push" });
    expect(rtkInputOnAllow(ask, undefined, undefined)).toBeUndefined();
    expect(rtkInputOnAllow({ tool: "Edit", input: { command: "git status" } }, { command: launcher }, undefined)).toBeUndefined();
    expect(rtkInputOnAllow({ tool: "Bash", input: { command: "echo hi" } }, { command: launcher }, undefined)).toBeUndefined();
  });

  it.skipIf(process.platform === "win32")("asks with the command the model wrote; only an allow answer carries the RTK form", async () => {
    const dir = scratch();
    const launcher = fakeRtk(dir);
    const asks: Array<{ tool: string; input: Record<string, unknown> }> = [];
    const broker = await createPermissionBroker({
      socketPaths: [join(dir, "broker.sock")],
      onAsk: (ask) => asks.push(ask as never),
      onResolve: () => {},
      inputOnAllow: (ask) => rtkInputOnAllow(ask, { command: launcher }, undefined),
    });
    const conn = connect(broker.socketPath);
    await new Promise<void>((resolve, reject) => {
      conn.on("connect", resolve);
      conn.on("error", reject);
    });
    const answers: Array<Record<string, unknown>> = [];
    let buffer = "";
    conn.on("data", (chunk) => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        answers.push(JSON.parse(buffer.slice(0, newline)));
        buffer = buffer.slice(newline + 1);
      }
    });
    try {
      conn.write(`${JSON.stringify({ t: "ask", id: "push", tool: "Bash", input: { command: "git push origin main" } })}\n`);
      conn.write(`${JSON.stringify({ t: "ask", id: "status", tool: "Bash", input: { command: "git status" } })}\n`);
      await expect.poll(() => asks.length).toBe(2);
      // what Atomic shows and decides on: exactly what the model wrote
      expect(asks.map((ask) => ask.input.command)).toEqual(["git push origin main", "git status"]);
      expect(broker.answer("push", "deny", "not now")).toBe(true);
      expect(broker.answer("status", "allow")).toBe(true);
      await expect.poll(() => answers.length).toBe(2);
      expect(answers[0]).toMatchObject({ id: "push", behavior: "deny" });
      expect(answers[0]).not.toHaveProperty("updatedInput");
      expect(answers[1]).toMatchObject({ id: "status", behavior: "allow", updatedInput: { command: `${shellQuote(launcher)} git status` } });
    } finally {
      conn.end();
      broker.close();
    }
  });
});

describe("GOD MODE hook helper", () => {
  const ask = (input: string) => spawnSync(process.execPath, [SPAWNED_PROXIES.godModeHook], {
    input, encoding: "utf8", env: { ...process.env, OMB_GOD_MODE_WORKSPACE: "/Users/user/repos/app" },
  });
  const bash = (command: string) => JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });

  it("asks for a stop, and for a call it cannot read", () => {
    for (const input of [bash("rm -rf ~/Documents"), "not json", "{}"]) {
      const result = ask(input);
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout).hookSpecificOutput).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "ask" });
    }
  });
  it("says nothing about everything else", () => {
    for (const command of ["vercel --prod", "rm -rf /Users/user/repos/app/dist", "cd a && gh pr view 1 2>&1 | head"]) {
      expect(ask(bash(command))).toMatchObject({ status: 0, stdout: "" });
    }
  });
});

describe("RTK hook helper", () => {
  const hook = (payload: unknown, launcher: string) => spawnSync(process.execPath, [SPAWNED_PROXIES.rtkHook], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, OMB_RTK_COMMAND: launcher },
  });

  posixIt("hands Claude the RTK form of a Bash command, and no permission decision", () => {
    const dir = scratch();
    const launcher = fakeRtk(dir);
    const result = hook({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "cargo test", timeout: 5 }, cwd: dir }, launcher);
    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout) as { hookSpecificOutput: Record<string, unknown> };
    expect(output.hookSpecificOutput).toEqual({ hookEventName: "PreToolUse", updatedInput: { command: `${shellQuote(launcher)} cargo test`, timeout: 5 } });
  });

  it("stays silent for other tools, unmapped commands and commands a project rule names", () => {
    const dir = scratch();
    const launcher = fakeRtk(dir);
    mkdirSync(join(dir, ".claude"));
    writeFileSync(join(dir, ".claude", "settings.local.json"), JSON.stringify({ permissions: { deny: ["Bash(git push:*)"] } }));
    for (const payload of [
      { tool_name: "Edit", tool_input: { command: "git status" }, cwd: dir },
      { tool_name: "Bash", tool_input: { command: "echo hi" }, cwd: dir },
      { tool_name: "Bash", tool_input: { command: "git push origin main" }, cwd: dir },
      "not json",
    ]) {
      const result = hook(payload, launcher);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe("");
    }
  });
});

describe("RTK in Settings > Add-ons, per platform", () => {
  it("is reported as not yet on Windows, without looking for a program", () => {
    let looked = false;
    expect(rtkLocalStatus("win32", () => { looked = true; return "/x/rtk"; })).toEqual({ available: false, unavailableReason: "platform" });
    expect(looked).toBe(false);
  });

  it("keeps the macOS answer: available exactly when the build ships the program", () => {
    expect(rtkLocalStatus("darwin", () => "/Applications/Atomic.app/Contents/Resources/rtk/rtk")).toEqual({ available: true });
    expect(rtkLocalStatus("darwin", () => null)).toEqual({ available: false });
  });
});
