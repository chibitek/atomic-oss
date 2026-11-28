import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CLI_LOGINS, CliLoginRunner, deviceCode, signInLink, terminalWrapped } from "./cli-login.ts";
import { removeTempDir } from "./testing/cleanup.ts";

describe("reading a CLI's sign-in output", () => {
  it("finds the vendor's link and ignores links elsewhere", () => {
    const output = "See https://docs.example.com/help\nOpen https://accounts.x.ai/device?x=1. Then come back.";
    expect(signInLink(output, CLI_LOGINS.grokAgent!.hosts)).toBe("https://accounts.x.ai/device?x=1");
    expect(signInLink("go to https://evil.example/cursor.com", CLI_LOGINS.cursorAgent!.hosts)).toBeUndefined();
    expect(signInLink("http://cursor.com/login", CLI_LOGINS.cursorAgent!.hosts)).toBeUndefined();
    expect(signInLink("\u001b[1mhttps://cursor.com/loginDeepControl?challenge=abc\u001b[0m", CLI_LOGINS.cursorAgent!.hosts)).toBe("https://cursor.com/loginDeepControl?challenge=abc");
  });

  it("finds a device code", () => {
    expect(deviceCode("Enter the code: WDJB-MJHT to continue")).toBe("WDJB-MJHT");
    expect(deviceCode("your code is ABC123XY")).toBe("ABC123XY");
    expect(deviceCode("visit the page and type ABCD-1234")).toBe("ABCD-1234");
    expect(deviceCode("nothing here")).toBeUndefined();
  });

  it("wraps the command in a pseudo-terminal where `script` exists", () => {
    expect(terminalWrapped("/x/grok", ["login"], "darwin", () => true)).toEqual({ command: "/usr/bin/script", args: ["-q", "/dev/null", "/x/grok", "login"] });
    expect(terminalWrapped("/x/grok", ["login"], "linux", () => true)).toEqual({ command: "/usr/bin/script", args: ["-qfec", "'/x/grok' 'login'", "/dev/null"] });
    expect(terminalWrapped("/x/grok", ["login"], "win32", () => true)).toEqual({ command: "/x/grok", args: ["login"] });
  });

  it("uses device-code sign-in for Grok and never opens a browser for Cursor", () => {
    expect(CLI_LOGINS.grokAgent!.args).toEqual(["login", "--device-auth"]);
    // Hermes: the Nous account sign-in alone, with the link shown in Atomic.
    expect(CLI_LOGINS.hermesAgent!.args).toEqual(["auth", "add", "nous", "--type", "oauth", "--no-browser"]);
    expect(signInLink("Open https://portal.nousresearch.com/device?user_code=ABCD-EFGH to sign in", CLI_LOGINS.hermesAgent!.hosts))
      .toBe("https://portal.nousresearch.com/device?user_code=ABCD-EFGH");
    expect(signInLink("Open https://nousresearch.com.evil.example/device", CLI_LOGINS.hermesAgent!.hosts)).toBeUndefined();
    expect(CLI_LOGINS.cursorAgent!.env).toEqual({ NO_OPEN_BROWSER: "1" });
  });
});

describe.skipIf(process.platform === "win32")("running a sign-in", () => {
  const dirs: string[] = [];
  const runner = new CliLoginRunner();
  afterEach(async () => {
    await runner.stopAll();
    for (const dir of dirs.splice(0)) await removeTempDir(dir);
  });
  function fakeCli(body: string): string {
    const dir = mkdtempSync(join(tmpdir(), "omb-cli-login-"));
    dirs.push(dir);
    const file = join(dir, "fake-login");
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
    return file;
  }
  const spec = { args: ["login"], hosts: ["x.ai"] };

  it("shows the link and code, then succeeds only when the engine confirms", async () => {
    const cli = fakeCli(`echo "Visit https://accounts.x.ai/device and enter code WDJB-MJHT"; while [ ! -f "$0.continue" ]; do sleep 0.05; done; exit 0`);
    const flow = runner.start(cli, spec, { plainPipes: true, verify: async () => true });
    await expect.poll(() => runner.status(flow.id), { timeout: 5_000 }).toMatchObject({ state: "waiting", url: "https://accounts.x.ai/device", code: "WDJB-MJHT" });
    writeFileSync(`${cli}.continue`, "continue");
    expect(await runner.settled(flow.id)).toMatchObject({ state: "succeeded" });
  });

  it("fails when the CLI exits 0 but the engine is still signed out, or the CLI fails", async () => {
    const ok = runner.start(fakeCli("exit 0"), spec, { plainPipes: true, verify: async () => false });
    expect(await runner.settled(ok.id)).toMatchObject({ state: "failed" });
    const bad = runner.start(fakeCli(`echo "Error: network unreachable"; exit 2`), spec, { plainPipes: true });
    expect(await runner.settled(bad.id)).toMatchObject({ state: "failed", detail: expect.stringContaining("network unreachable") });
  });

  it("can be cancelled, and expires", async () => {
    const waiting = runner.start(fakeCli("echo code ABCD-EFGH; sleep 30"), spec, { plainPipes: true });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await runner.stop(waiting.id);
    expect(await runner.settled(waiting.id)).toMatchObject({ state: "cancelled" });
    const slow = runner.start(fakeCli("sleep 30"), spec, { plainPipes: true, ttlMs: 200 });
    expect(await runner.settled(slow.id)).toMatchObject({ state: "expired" });
  });
});
