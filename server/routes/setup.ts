// The setup wizard's server side. Everything here starts only when the person
// clicks, and every long task becomes a job the wizard polls.
//   GET    /api/setup/machine                  this computer: chip, memory, npm, Ollama, Podman, the local model pick
//   POST   /api/setup/jobs { kind, instanceId? }  start (or join) a job
//   GET    /api/setup/jobs/:id                 a job's progress
//   DELETE /api/setup/jobs/:id                 cancel it
//   POST   /api/setup/engine-test { instanceId }  re-check one engine now
//   GET    /api/setup/log                      what setup did here, for diagnostics
//   GET    /api/setup/model-capabilities?name=  what an installed Ollama model can do
// Job kinds:
//   engine-install  npm (bundled npm), a managed download, or the vendor's script
//   engine-login    the engine CLI's own sign-in, in a pseudo-terminal
//   ollama-install  download, verify and open the Ollama app
//   ollama-start    open the installed Ollama app and wait for it to answer
//   podman-download download and verify Podman's installer, open it in Installer
//   podman-machine  create and start Podman's virtual machine
// Admin scope (not in CLIENT_ALLOW), refused to bots and on a hosted-models server.
import type { IncomingMessage } from "node:http";

import { recommendLocalModel, validLocalModelTag, type MachineInfo } from "../../shared/local-models.ts";
import type { EngineInstall, EngineInstallProgress } from "../contracts.ts";
import { AppInstallError } from "../app-installers.ts";
import { CLI_LOGINS, type CliLoginRunner } from "../cli-login.ts";
import { JobFailure, type JobContext, type SetupJobs } from "../setup-jobs.ts";
import { runVendorInstaller, vendorInstallerFor, VendorInstallError } from "../vendor-install.ts";
import { setupLog, setupLogEntries } from "../setup-log.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface SetupInstance {
  instanceId: string;
  driverKind: string;
  access?: string;
  install?: EngineInstall;
  cli?: string | null;
  cliDefault?: string;
  snapshot: { state: string; authenticated?: boolean; reason?: string };
}

export interface SetupRouteDeps {
  jobs: SetupJobs;
  logins: CliLoginRunner;
  /** One engine, freshly probed (its CLI's version and sign-in checked now). */
  describeInstance: (instanceId: string) => Promise<SetupInstance | null>;
  /** npm or managed install through the engine registry; false when it has none. */
  installRuntime: (instanceId: string, onProgress?: (progress: EngineInstallProgress) => void) => Promise<boolean>;
  machine: () => MachineInfo;
  npm: () => "bundled" | "system" | "missing";
  ollama: () => Promise<"running" | "stopped" | "missing">;
  podman: () => Promise<{ installed: boolean; path: string | null; running: boolean }>;
  installOllama: (context: JobContext) => Promise<void>;
  /** Open the installed Ollama app; resolves once it answers. */
  startOllama: (context: JobContext) => Promise<void>;
  openPodmanInstaller: (context: JobContext) => Promise<void>;
  startPodmanMachine: (podman: string) => Promise<void>;
  ollamaUrl: string;
  fetchImpl?: typeof fetch;
  disabled: () => boolean;
  fromBot?: (req: IncomingMessage) => boolean;
  platform?: NodeJS.Platform;
}

/** The same rule as the app's engineReady: installed and, unless it is a
 * custom engine, signed in. */
export function engineWorks(instance: SetupInstance | null): boolean {
  if (!instance || instance.snapshot.state !== "available") return false;
  return instance.access === "custom" || instance.snapshot.authenticated !== false;
}

const JOB_KINDS = new Set(["engine-install", "engine-login", "ollama-install", "ollama-start", "podman-download", "podman-machine"]);

/** Turn an installer's error into a job failure with a stable reason word. */
function failure(error: unknown): JobFailure {
  if (error instanceof JobFailure) return error;
  if (error instanceof VendorInstallError || error instanceof AppInstallError) return new JobFailure(error.reason, error.detail);
  return new JobFailure("failed", error instanceof Error ? error.message : String(error));
}

export function createSetupRoutes(deps: SetupRouteDeps): RouteHandler {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const platform = deps.platform ?? process.platform;

  const installEngine = async (instanceId: string, context: JobContext) => {
    context.update({ phase: "checking", detail: "Checking what is already installed" });
    const before = await deps.describeInstance(instanceId);
    if (!before) throw new JobFailure("unknown-engine");
    if (before.snapshot.state === "available") return;
    context.update({ phase: "installing", detail: before.snapshot.reason ? `Not ready yet: ${before.snapshot.reason}` : undefined });
    try {
      if (await deps.installRuntime(instanceId, (progress) => context.update(progress))) {
        context.update({ phase: "checking", detail: "Checking the new install" });
        const after = await deps.describeInstance(instanceId);
        if (after?.snapshot.state !== "available") throw new JobFailure("missing-cli", after?.snapshot.reason ?? "");
        return;
      }
    } catch (error) {
      throw failure(error);
    }
    const vendor = vendorInstallerFor(before.install, platform);
    if (!vendor) throw new JobFailure("no-installer");
    const cli = (before.cli ?? before.cliDefault ?? "").split(/\s+/)[0] || undefined;
    try {
      await runVendorInstaller(vendor, {
        cli,
        signal: context.signal,
        onProgress: (progress) => context.update({ phase: progress.phase, detail: progress.detail }),
      });
    } catch (error) {
      throw failure(error);
    }
    const after = await deps.describeInstance(instanceId);
    if (after?.snapshot.state !== "available") throw new JobFailure("missing-cli", after?.snapshot.reason ?? "");
  };

  const signIn = async (instanceId: string, context: JobContext) => {
    const instance = await deps.describeInstance(instanceId);
    if (!instance) throw new JobFailure("unknown-engine");
    const spec = CLI_LOGINS[instance.driverKind];
    if (!spec) throw new JobFailure("no-sign-in");
    if (instance.snapshot.state !== "available") throw new JobFailure("not-installed");
    if (engineWorks(instance)) return;
    const cli = (instance.cli ?? instance.cliDefault ?? "").split(/\s+/)[0];
    if (!cli) throw new JobFailure("not-installed");
    const flow = deps.logins.start(cli, spec, { verify: async () => engineWorks(await deps.describeInstance(instanceId)) });
    const stop = () => void deps.logins.stop(flow.id);
    context.signal.addEventListener("abort", stop, { once: true });
    try {
      for (;;) {
        const current = deps.logins.status(flow.id);
        if (!current) throw new JobFailure("failed");
        context.update({ phase: current.state, url: current.url, code: current.code, detail: current.detail });
        if (current.state === "succeeded") return;
        if (current.state !== "starting" && current.state !== "waiting") throw new JobFailure(current.state, current.detail);
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
    } finally {
      context.signal.removeEventListener("abort", stop);
    }
  };

  /** Every job's end goes in the setup log, failures with their output. */
  const logged = (kind: string, subject: string, run: (context: JobContext) => Promise<void>) => async (context: JobContext) => {
    const started = Date.now();
    try {
      await run(context);
      setupLog("job", `${kind} finished in ${Math.round((Date.now() - started) / 1000)} s`, { subject });
    } catch (error) {
      const why = failure(error);
      if (!context.signal.aborted) setupLog("job", `${kind} failed (${why.reason}) after ${Math.round((Date.now() - started) / 1000)} s`, { subject, detail: why.detail });
      throw error;
    }
  };

  return async ({ req, res, url, path, method, json, readBody }) => {
    if (!path.startsWith("/api/setup/")) return PASS;
    res.setHeader("cache-control", "no-store");
    if (deps.fromBot?.(req)) return json(res, 403, { error: "Bots cannot change this computer's setup." });
    if (deps.disabled()) return json(res, 403, { error: "This server's administrator manages its setup." });

    if (path === "/api/setup/machine" && method === "GET") {
      const machine = deps.machine();
      const [ollama, podman] = await Promise.all([deps.ollama().catch(() => "missing" as const), deps.podman().catch(() => ({ installed: false, path: null, running: false }))]);
      return json(res, 200, {
        ...machine,
        npm: deps.npm(),
        ollama,
        podman: { installed: podman.installed, running: podman.running },
        localModel: recommendLocalModel(machine),
      });
    }

    if (path === "/api/setup/jobs" && method === "POST") {
      if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
        return json(res, 415, { error: "content-type must be application/json" });
      }
      const body = await readBody(req, 4_096);
      const kind = typeof body?.kind === "string" ? body.kind : "";
      if (!JOB_KINDS.has(kind)) return json(res, 400, { error: "Unknown setup task." });
      const instanceId = typeof body?.instanceId === "string" ? body.instanceId : "";
      if (kind.startsWith("engine-") && !/^[\w.-]{1,120}$/.test(instanceId)) return json(res, 400, { error: "Choose an engine." });
      let job;
      if (kind === "engine-install") job = deps.jobs.start(kind, instanceId, logged(kind, instanceId, (context) => installEngine(instanceId, context)));
      else if (kind === "engine-login") job = deps.jobs.start(kind, instanceId, logged(kind, instanceId, (context) => signIn(instanceId, context)));
      else if (kind === "ollama-install") {
        job = deps.jobs.start(kind, "ollama", async (context) => {
          if ((await deps.ollama()) !== "missing") return;
          try { await deps.installOllama(context); } catch (error) { throw failure(error); }
        });
      } else if (kind === "ollama-start") {
        job = deps.jobs.start(kind, "ollama", async (context) => {
          const state = await deps.ollama();
          if (state === "running") return;
          if (state === "missing") throw new JobFailure("not-installed");
          context.update({ phase: "starting" });
          try { await deps.startOllama(context); } catch (error) { throw failure(error); }
        });
      } else if (kind === "podman-download") {
        job = deps.jobs.start(kind, "podman", async (context) => {
          if ((await deps.podman()).installed) return;
          try { await deps.openPodmanInstaller(context); } catch (error) { throw failure(error); }
        });
      } else {
        job = deps.jobs.start(kind, "podman", async (context) => {
          const podman = await deps.podman();
          if (!podman.installed || !podman.path) throw new JobFailure("not-installed");
          if (podman.running) return;
          context.update({ phase: "starting" });
          try { await deps.startPodmanMachine(podman.path); } catch (error) { throw failure(error); }
        });
      }
      return json(res, 202, { job });
    }

    if (path === "/api/setup/log" && method === "GET") {
      return json(res, 200, { entries: setupLogEntries() });
    }

    const jobPath = /^\/api\/setup\/jobs\/([\w-]{1,64})$/.exec(path);
    if (jobPath && method === "GET") {
      const job = deps.jobs.get(jobPath[1]!);
      return job ? json(res, 200, { job }) : json(res, 404, { error: "That setup task is no longer running." });
    }
    if (jobPath && method === "DELETE") {
      return json(res, 200, { ok: deps.jobs.cancel(jobPath[1]!) });
    }

    if (path === "/api/setup/engine-test" && method === "POST") {
      if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
        return json(res, 415, { error: "content-type must be application/json" });
      }
      const body = await readBody(req, 4_096);
      const instanceId = typeof body?.instanceId === "string" ? body.instanceId : "";
      const instance = /^[\w.-]{1,120}$/.test(instanceId) ? await deps.describeInstance(instanceId) : null;
      if (!instance) return json(res, 404, { error: "That engine is not set up here." });
      const ok = engineWorks(instance);
      return json(res, 200, {
        ok,
        state: instance.snapshot.state,
        signedIn: instance.snapshot.authenticated !== false,
        ...(ok || !instance.snapshot.reason ? {} : { detail: instance.snapshot.reason }),
      });
    }

    if (path === "/api/setup/model-capabilities" && method === "GET") {
      const name = url.searchParams.get("name") ?? "";
      if (!validLocalModelTag(name)) return json(res, 400, { error: "Choose a model." });
      try {
        const response = await fetchImpl(`${deps.ollamaUrl.replace(/\/$/, "")}/api/show`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: name }),
          signal: AbortSignal.timeout(5_000),
        });
        if (!response.ok) return json(res, 404, { error: "Ollama does not have that model." });
        const shown = (await response.json()) as { capabilities?: unknown };
        const capabilities = Array.isArray(shown.capabilities) ? shown.capabilities.filter((entry): entry is string => typeof entry === "string") : [];
        return json(res, 200, { name, capabilities, tools: capabilities.includes("tools") });
      } catch {
        return json(res, 503, { error: "Ollama is not running." });
      }
    }

    return PASS;
  };
}
