// Run an engine vendor's official install script from inside Atomic, so the
// setup wizard can install Grok, Cursor, Kimi, Qwen and Muse Code without
// Terminal.
//
// What runs is exactly what the vendor documents, `curl <url> | bash`, minus
// the pipe: the script is fetched over https from the URL in the driver's own
// install descriptor, only when that URL's host is one of the vendors' known
// hosts, and run with bash in a background process with no terminal and no
// stdin. Nothing from a request chooses the URL or the arguments.
//
// None of these vendors publishes a checksum for the script itself. The Kimi
// and Qwen scripts verify their own downloads with SHA-256; the Grok and
// Cursor scripts rely on https. The script runs as this user and writes only
// to the vendor's usual folders under the home directory.
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { EngineInstall } from "./contracts.ts";
import { stripWorkspaceCredentialEnv } from "./config.ts";
import { augmentedPath, findCliCandidates, resetPathCache } from "./env-path.ts";
import { describeProbeFailure, firstRunTimeoutMs, killCliTree, probeCli, spawnCli } from "./procs.ts";

/** Official installer hosts. A descriptor naming any other host is refused. */
export const VENDOR_INSTALLER_HOSTS: Readonly<Record<string, string>> = Object.freeze({
  "x.ai": "Grok",
  "cursor.com": "Cursor",
  "code.kimi.com": "Kimi",
  "cdn.kimi.com": "Kimi",
  "qwen-code-assets.oss-cn-hangzhou.aliyuncs.com": "Qwen",
  "dev.meta.ai": "Meta",
});

/** Whether the vendor's script checks what it downloads. Shown under "Show details". */
export const VENDOR_SCRIPT_VERIFIES: Readonly<Record<string, boolean>> = Object.freeze({
  "x.ai": false,
  "cursor.com": false,
  "code.kimi.com": true,
  "cdn.kimi.com": true,
  "qwen-code-assets.oss-cn-hangzhou.aliyuncs.com": true,
  // Meta's script checks its launcher against the served SHA-256, and the
  // launcher checks the muse binary against the release channel's.
  "dev.meta.ai": true,
});

const MAX_SCRIPT_BYTES = 1024 * 1024;
const MAX_OUTPUT = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 10 * 60_000;

export interface VendorInstaller {
  url: string;
  host: string;
  vendor: string;
  verifiesDownload: boolean;
  shell?: "powershell";
}

/** Select only a provider-declared script with a supported shell and HTTPS host. */
export function vendorInstallerFor(install: EngineInstall | undefined, platform: NodeJS.Platform = process.platform): VendorInstaller | null {
  const script = install?.vendorScript?.[platform as "darwin" | "linux" | "win32"];
  if (!script || script.shell !== (platform === "win32" ? "powershell" : "bash")) return null;
  let url: URL;
  try {
    url = new URL(script.url);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  const vendor = VENDOR_INSTALLER_HOSTS[url.hostname];
  if (!vendor) return null;
  return { url: url.href, host: url.hostname, vendor, verifiesDownload: VENDOR_SCRIPT_VERIFIES[url.hostname] === true, ...(platform === "win32" ? { shell: "powershell" as const } : {}) };
}

export interface InstallProgress {
  phase: "downloading" | "installing" | "checking";
  /** The last few plain lines of the installer's output, for "Show details". */
  detail?: string;
}

export interface VendorInstallOptions {
  /** The command the script must leave on PATH, checked afterwards. */
  cli?: string;
  timeoutMs?: number;
  /** Deadline for the CLI's first `--version` run; firstRunTimeoutMs() by default. */
  firstRunTimeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  /** The shell; `/bin/bash` by default. Tests pass a fake. */
  bash?: string;
  onProgress?: (progress: InstallProgress) => void;
  signal?: AbortSignal;
}

/** Plain-language failure, with the technical part kept separately. */
export class VendorInstallError extends Error {
  readonly reason: "download" | "refused" | "failed" | "timeout" | "missing-cli" | "cancelled";
  readonly detail: string;
  // Plain fields, not parameter properties: Node's type stripping (the dev
  // server) cannot run those.
  constructor(reason: "download" | "refused" | "failed" | "timeout" | "missing-cli" | "cancelled", detail = "") {
    super(reason);
    this.reason = reason;
    this.detail = detail;
  }
}

/** Fetch the vendor script over https, refusing redirects to other hosts. */
export async function fetchVendorScript(installer: VendorInstaller, fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<string> {
  let response: Response;
  try {
    response = await fetchImpl(installer.url, { redirect: "follow", signal: signal ?? AbortSignal.timeout(60_000) });
  } catch (error) {
    if (signal?.aborted) throw new VendorInstallError("cancelled");
    throw new VendorInstallError("download", error instanceof Error ? error.message : String(error));
  }
  const finalUrl = new URL(response.url || installer.url);
  if (finalUrl.protocol !== "https:" || finalUrl.username || finalUrl.password || finalUrl.port || VENDOR_INSTALLER_HOSTS[finalUrl.hostname] !== installer.vendor) {
    throw new VendorInstallError("refused", `The installer was served from ${finalUrl.origin}, which is not the vendor's address.`);
  }
  if (!response.ok) throw new VendorInstallError("download", `HTTP ${response.status} from ${installer.url}`);
  const text = await response.text();
  if (Buffer.byteLength(text) > MAX_SCRIPT_BYTES) throw new VendorInstallError("refused", "The installer script is unexpectedly large.");
  const looksLikePowerShell = installer.shell === "powershell" && /^\s*(?:#|<#|\[|param\s*\(|\$|function\b)/i.test(text);
  if (!looksLikePowerShell && !/^#!\s*\/(?:usr\/)?bin\/(?:env\s+)?(?:ba)?sh\b/.test(text) && !/^\s*(?:#|set\s|[A-Za-z_]+=)/.test(text)) {
    throw new VendorInstallError("refused", "The download did not look like an install script.");
  }
  return text;
}

const running = new Map<string, Promise<void>>();

/** Install once; concurrent clicks for the same vendor share one run. */
export function runVendorInstaller(installer: VendorInstaller, options: VendorInstallOptions = {}): Promise<void> {
  const existing = running.get(installer.url);
  if (existing) return existing;
  const run = installOnce(installer, options).finally(() => running.delete(installer.url));
  running.set(installer.url, run);
  return run;
}

async function installOnce(installer: VendorInstaller, options: VendorInstallOptions): Promise<void> {
  options.onProgress?.({ phase: "downloading" });
  const script = await fetchVendorScript(installer, options.fetch, options.signal);
  const work = mkdtempSync(join(tmpdir(), "atomic-vendor-install-"));
  try {
    const file = join(work, installer.shell === "powershell" ? "install.ps1" : "install.sh");
    writeFileSync(file, script, { mode: 0o700 });
    options.onProgress?.({ phase: "installing" });
    const env: NodeJS.ProcessEnv = {
      ...(options.env ?? process.env),
      PATH: augmentedPath(),
      NO_COLOR: "1",
      TERM: "dumb",
      // Cursor's script opens nothing, but its CLI's login would.
      NO_OPEN_BROWSER: "1",
    };
    stripWorkspaceCredentialEnv(env as Record<string, string | undefined>);
    const result = await runScript(installer.shell === "powershell" ? "powershell.exe" : options.bash ?? "/bin/bash", file, env, work, options, installer.shell === "powershell");
    if (result.code !== 0) throw new VendorInstallError("failed", tail(result.output));
    options.onProgress?.({ phase: "checking", detail: tail(result.output) });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  resetPathCache();
  if (!options.cli) return;
  if (findCliCandidates(options.cli).length === 0) {
    throw new VendorInstallError("missing-cli", `The ${installer.vendor} installer finished, but no \`${options.cli}\` command was found afterwards.`);
  }
  // Found is not started. Run it once with the first-run deadline, as the
  // npm path does (engine-install.ts): a new binary's first launch waits on
  // an antivirus scan and, for single-file builds, unpacks itself. Without
  // this the wizard's short detection probe is that first launch, and a
  // working install reads as missing.
  const env: NodeJS.ProcessEnv = { ...(options.env ?? process.env), PATH: augmentedPath() };
  stripWorkspaceCredentialEnv(env as Record<string, string | undefined>);
  const check = await probeCli(options.cli, ["--version"], { timeoutMs: options.firstRunTimeoutMs ?? firstRunTimeoutMs(), env });
  if (!check.ok) {
    throw new VendorInstallError(
      check.timedOut ? "timeout" : "failed",
      `The ${installer.vendor} installer finished, but \`${options.cli}\` does not start.\n${describeProbeFailure(options.cli, ["--version"], check)}`,
    );
  }
}

function runScript(
  bash: string,
  file: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
  options: VendorInstallOptions,
  powershell = false,
): Promise<{ code: number | null; output: string }> {
  return new Promise((resolveRun, rejectRun) => {
    let child: ChildProcess;
    try {
      // its own process group (spawnCli), so a stop reaps everything it started
      child = spawnCli(bash, powershell ? ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file] : [file], { env, cwd, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      rejectRun(new VendorInstallError("failed", error instanceof Error ? error.message : String(error)));
      return;
    }
    let output = "";
    let lastReport = 0;
    const receive = (chunk: Buffer) => {
      if (output.length < MAX_OUTPUT) output += chunk.toString("utf8").slice(0, MAX_OUTPUT - output.length);
      const now = Date.now();
      if (now - lastReport > 500) {
        lastReport = now;
        options.onProgress?.({ phase: "installing", detail: tail(output) });
      }
    };
    child.stdout?.on("data", receive);
    child.stderr?.on("data", receive);
    let stopped: "timeout" | "cancelled" | null = null;
    const stop = (why: "timeout" | "cancelled") => {
      if (stopped) return;
      stopped = why;
      void killCliTree(child).finally(() => rejectRun(new VendorInstallError(why, tail(output))));
    };
    const timer = setTimeout(() => stop("timeout"), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    timer.unref();
    const onAbort = () => stop("cancelled");
    options.signal?.addEventListener("abort", onAbort, { once: true });
    child.once("error", (error) => {
      clearTimeout(timer);
      if (!stopped) rejectRun(new VendorInstallError("failed", error.message));
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      if (!stopped) resolveRun({ code, output });
    });
  });
}

/** The last lines of output, without colour codes, for "Show details". */
export function tail(output: string, lines = 8): string {
  const clean = stripVTControlCharacters(output).replace(/\r/g, "\n").trim();
  return clean.split("\n").filter((line) => line.trim()).slice(-lines).join("\n").slice(-1200);
}
