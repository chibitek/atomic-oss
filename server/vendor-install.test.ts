import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerPathDir, resetPathCacheForTests } from "./env-path.ts";
import { removeTempDir } from "./testing/cleanup.ts";
import { fetchVendorScript, runVendorInstaller, tail, vendorInstallerFor, VendorInstallError, type InstallProgress } from "./vendor-install.ts";

import { GrokAgentDriver } from "./drivers/acp/grok.ts";
import { CursorAgentDriver } from "./drivers/acp/cursor.ts";
import { KimiAgentDriver } from "./drivers/acp/kimi.ts";
import { QwenAgentDriver } from "./drivers/acp/qwen.ts";

const grok = GrokAgentDriver.install!;
const cursor = CursorAgentDriver.install!;

describe("which vendor scripts Atomic will run", () => {
  it("routes actual provider declarations without inspecting display commands", () => {
    for (const driver of [GrokAgentDriver, CursorAgentDriver, KimiAgentDriver, QwenAgentDriver]) {
      for (const platform of ["darwin", "linux", "win32"] as const) {
        const install = { ...driver.install, command: {} };
        expect(vendorInstallerFor(install, platform)?.url).toBe(driver.install!.vendorScript![platform]!.url);
        expect(vendorInstallerFor(install, platform)?.shell).toBe(platform === "win32" ? "powershell" : undefined);
      }
    }
    expect(vendorInstallerFor(cursor, "win32")?.url).toBe("https://cursor.com/install?win32=true");
  });

  it("refuses undeclared commands, wrong shells and untrusted URLs", () => {
    for (const url of ["https://evil.example/install.ps1", "http://x.ai/install.ps1", "https://user:pw@x.ai/install.ps1", "https://x.ai:444/install.ps1"]) {
      expect(vendorInstallerFor({ vendorScript: { win32: { url, shell: "powershell" } } }, "win32")).toBeNull();
    }
    expect(vendorInstallerFor({ vendorScript: { win32: { url: "https://x.ai/install.sh", shell: "bash" } } }, "win32")).toBeNull();
    expect(vendorInstallerFor({ command: { win32: "irm https://x.ai/cli/install.ps1 | iex" } }, "win32")).toBeNull();
    expect(vendorInstallerFor(undefined, "darwin")).toBeNull();
  });
});

const script = "#!/bin/bash\necho installing\n";
function fakeFetch(body: string, finalUrl = "https://x.ai/cli/install.sh", status = 200): typeof fetch {
  return (async () => {
    const res = new Response(body, { status });
    Object.defineProperty(res, "url", { value: finalUrl });
    return res;
  }) as typeof fetch;
}

describe("fetching the script", () => {
  const installer = vendorInstallerFor(grok, "darwin")!;

  it("accepts a shell script from the vendor's own host", async () => {
    await expect(fetchVendorScript(installer, fakeFetch(script))).resolves.toBe(script);
  });

  it("accepts PowerShell syntax but rejects downloaded HTML", async () => {
    const windows = vendorInstallerFor(grok, "win32")!;
    await expect(fetchVendorScript(windows, fakeFetch("$ErrorActionPreference = 'Stop'", windows.url))).resolves.toContain("Stop");
    await expect(fetchVendorScript(windows, fakeFetch("<!doctype html>", windows.url))).rejects.toMatchObject({ reason: "refused" });
  });

  it("allows Kimi's official CDN but never redirects between vendors", async () => {
    const kimi = vendorInstallerFor(KimiAgentDriver.install!, "win32")!;
    const body = "$ErrorActionPreference = 'Stop'";
    await expect(fetchVendorScript(kimi, fakeFetch(body, "https://cdn.kimi.com/kimi-code/install.ps1"))).resolves.toBe(body);
    for (const url of ["https://cdn.kimi.com/kimi-code/install.ps1", "https://cursor.com/install", "https://user:pw@x.ai/install", "https://x.ai:444/install"]) {
      await expect(fetchVendorScript(installer, fakeFetch(script, url))).rejects.toMatchObject({ reason: "refused" });
    }
  });

  it("refuses a redirect to another host, an HTML page, and an HTTP error", async () => {
    await expect(fetchVendorScript(installer, fakeFetch(script, "https://evil.example/x.sh"))).rejects.toMatchObject({ reason: "refused" });
    await expect(fetchVendorScript(installer, fakeFetch("<!doctype html><p>hi"))).rejects.toMatchObject({ reason: "refused" });
    await expect(fetchVendorScript(installer, fakeFetch("nope", undefined, 503))).rejects.toMatchObject({ reason: "download" });
    const offline = (async () => { throw new Error("getaddrinfo ENOTFOUND"); }) as typeof fetch;
    await expect(fetchVendorScript(installer, offline)).rejects.toMatchObject({ reason: "download", detail: "getaddrinfo ENOTFOUND" });
  });
});

describe.skipIf(process.platform === "win32")("running the script", () => {
  let scratch: string;
  let home: string;
  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "omb-vendor-install-"));
    home = join(scratch, "home");
    mkdirSync(home);
    resetPathCacheForTests();
  });
  afterEach(async () => {
    resetPathCacheForTests();
    await removeTempDir(scratch);
  });

  const installer = { url: "https://x.ai/cli/install.sh", host: "x.ai", vendor: "Grok", verifiesDownload: false };

  it("runs the vendor script with bash, no terminal and no workspace secrets, then finds the CLI", async () => {
    const bin = join(home, ".grok", "bin");
    registerPathDir(bin);
    const body = `#!/bin/bash\nmkdir -p "${bin}"\nprintf '#!/bin/sh\\necho grok 1.0\\n' > "${bin}/fakegrok"\nchmod +x "${bin}/fakegrok"\n[ -t 0 ] && echo HAD_TTY\necho "secret=\${XAI_API_KEY:-none}"\necho done\n`;
    const progress: InstallProgress[] = [];
    await runVendorInstaller(installer, {
      cli: "fakegrok",
      fetch: fakeFetch(body),
      env: { ...process.env, XAI_API_KEY: "workspace-secret" },
      onProgress: (event) => progress.push(event),
    });
    expect(existsSync(join(bin, "fakegrok"))).toBe(true);
    expect(progress.map((event) => event.phase)).toEqual(expect.arrayContaining(["downloading", "installing", "checking"]));
    const last = progress.at(-1)!;
    expect(last.detail).toContain("secret=none");
    expect(last.detail).not.toContain("HAD_TTY");
  });

  it("runs PowerShell installers noninteractively through the background process path", async () => {
    const bin = join(scratch, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "powershell.exe"), '#!/bin/sh\n[ "$1" = "-NoProfile" ] && [ "$2" = "-NonInteractive" ] && [ "$5" = "-File" ] || exit 9\n[ -t 0 ] && exit 10\ncase "$6" in *.ps1) echo background-install-ok ;; *) exit 11 ;; esac\n', { mode: 0o755 });
    registerPathDir(bin);
    const progress: InstallProgress[] = [];
    const windows = vendorInstallerFor(grok, "win32")!;
    await runVendorInstaller(windows, { fetch: fakeFetch("# PowerShell installer\nWrite-Output done\n", windows.url), onProgress: (event) => progress.push(event) });
    expect(progress.at(-1)?.detail).toContain("background-install-ok");
  });

  it("reports a failing script with its last lines, and a script that leaves no command", async () => {
    const failed = await runVendorInstaller(installer, { fetch: fakeFetch("#!/bin/bash\necho 'curl: (6) Could not resolve host'\nexit 7\n") }).catch((error: VendorInstallError) => error);
    expect(failed).toBeInstanceOf(VendorInstallError);
    expect((failed as VendorInstallError).reason).toBe("failed");
    expect((failed as VendorInstallError).detail).toContain("Could not resolve host");
    await expect(runVendorInstaller(installer, { cli: "definitely-not-a-cli-xyz", fetch: fakeFetch(script) })).rejects.toMatchObject({ reason: "missing-cli" });
  });

  // Kimi's kimi.exe on a Windows runner: found right after install, but its
  // first launch outlasted the 15 s detection probe. The install itself now
  // makes that first run, with the longer first-run deadline.
  const kimiInstaller = { url: "https://code.kimi.com/kimi-code/install.sh", host: "code.kimi.com", vendor: "Kimi", verifiesDownload: true };
  const installCli = (name: string, body: string) => {
    const bin = join(home, ".kimi-code", "bin");
    registerPathDir(bin);
    return `#!/bin/bash\nmkdir -p "${bin}"\nprintf '${body}' > "${bin}/${name}"\nchmod +x "${bin}/${name}"\n`;
  };

  it("runs the new CLI once, waiting out a slow first start", async () => {
    const marker = join(scratch, "first-run");
    const script = installCli("fakekimi-slow", `#!/bin/sh\\nsleep 1\\necho ran > "${marker}"\\necho kimi 2.1.1\\n`);
    await runVendorInstaller(kimiInstaller, { cli: "fakekimi-slow", fetch: fakeFetch(script, kimiInstaller.url), firstRunTimeoutMs: 10_000 });
    expect(existsSync(marker)).toBe(true);
  });

  it("names a first start that never answers a timeout, and one that crashes a failure", async () => {
    const hangs = installCli("fakekimi-hangs", "#!/bin/sh\\nsleep 30\\n");
    await expect(runVendorInstaller(kimiInstaller, { cli: "fakekimi-hangs", fetch: fakeFetch(hangs, kimiInstaller.url), firstRunTimeoutMs: 300 }))
      .rejects.toMatchObject({ reason: "timeout", detail: expect.stringContaining("did not answer") });
    const crashes = installCli("fakekimi-crashes", "#!/bin/sh\\necho broken install >&2\\nexit 3\\n");
    await expect(runVendorInstaller(kimiInstaller, { cli: "fakekimi-crashes", fetch: fakeFetch(crashes, kimiInstaller.url) }))
      .rejects.toMatchObject({ reason: "failed", detail: expect.stringContaining("broken install") });
  });

  it("stops a script that hangs, and one that is cancelled", async () => {
    await expect(runVendorInstaller(installer, { fetch: fakeFetch("#!/bin/bash\nsleep 30\n"), timeoutMs: 300 })).rejects.toMatchObject({ reason: "timeout" });
    const controller = new AbortController();
    const run = runVendorInstaller(installer, { fetch: fakeFetch("#!/bin/bash\nsleep 30\n"), signal: controller.signal });
    setTimeout(() => controller.abort(), 300);
    await expect(run).rejects.toMatchObject({ reason: "cancelled" });
  });

  it("strips colour codes from what it shows", () => {
    expect(tail("\u001b[32mok\u001b[0m\r\nline two\n")).toBe("ok\nline two");
  });
});
