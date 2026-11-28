// Colima is the only container engine Atomic starts or talks to for the
// Local VM on macOS. Docker Desktop is never launched, and a docker context
// it leaves behind (desktop-linux) must not decide where `docker` commands
// go, so every docker invocation Atomic makes on a Mac is pinned to the
// Colima profile's socket through DOCKER_HOST.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import type { CommandRunner, ContainerRuntimeStatus } from "./container-computer.ts";

export const COLIMA_DEFAULT_PROFILE = "default";

type ReadText = (path: string) => string | null;

const readText: ReadText = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

function homeOf(env: NodeJS.ProcessEnv): string {
  return env.HOME?.trim() || homedir();
}

/** The Colima profile Atomic uses: the one named by a `colima-<profile>`
 * docker context (DOCKER_CONTEXT, then ~/.docker/config.json), else the
 * default profile. Any other context, Docker Desktop's included, is ignored:
 * it never redirects Atomic away from Colima. Reads a file only; never runs
 * docker, since docker itself is what this pins. */
export function colimaProfile(env: NodeJS.ProcessEnv = process.env, read: ReadText = readText): string {
  let context = env.DOCKER_CONTEXT?.trim() ?? "";
  if (!context) {
    const configDir = env.DOCKER_CONFIG?.trim() || join(homeOf(env), ".docker");
    try {
      const parsed = JSON.parse(read(join(configDir, "config.json")) ?? "{}") as { currentContext?: unknown };
      context = typeof parsed.currentContext === "string" ? parsed.currentContext.trim() : "";
    } catch {
      context = "";
    }
  }
  if (context.startsWith("colima-") && /^[A-Za-z0-9_.-]+$/.test(context.slice("colima-".length))) {
    return context.slice("colima-".length);
  }
  return COLIMA_DEFAULT_PROFILE;
}

/** Colima's docker socket for a profile. COLIMA_HOME wins; otherwise
 * ~/.colima, or ~/.config/colima when only that one holds the profile. */
export function colimaDockerSocket(
  profile: string = COLIMA_DEFAULT_PROFILE,
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync,
): string {
  const explicit = env.COLIMA_HOME?.trim();
  if (explicit) return join(explicit, profile, "docker.sock");
  const home = homeOf(env);
  const legacy = join(home, ".colima");
  const xdg = join(env.XDG_CONFIG_HOME?.trim() || join(home, ".config"), "colima");
  const base = !exists(join(legacy, profile)) && exists(join(xdg, profile)) ? xdg : legacy;
  return join(base, profile, "docker.sock");
}

export function colimaDockerHost(
  profile: string = COLIMA_DEFAULT_PROFILE,
  env: NodeJS.ProcessEnv = process.env,
  exists?: (path: string) => boolean,
): string {
  return `unix://${colimaDockerSocket(profile, env, exists)}`;
}

/** The environment for one `docker` invocation. On macOS it always targets
 * Colima: DOCKER_HOST is the Colima socket and DOCKER_CONTEXT is dropped (the
 * CLI refuses both at once). Elsewhere the environment is returned as is. */
export function dockerEnvForColima(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  options: { read?: ReadText; exists?: (path: string) => boolean } = {},
): NodeJS.ProcessEnv {
  if (platform !== "darwin") return env;
  const profile = colimaProfile(env, options.read);
  const pinned: NodeJS.ProcessEnv = { ...env, DOCKER_HOST: colimaDockerHost(profile, env, options.exists) };
  delete pinned.DOCKER_CONTEXT;
  return pinned;
}

// ── Starting Colima (container-computer.ts ensureContainerRuntime) ───────

export interface RuntimeStartPlan {
  label: "Colima";
  profile: string;
  start: { command: string; args: string[]; timeoutMs: number };
  stop: { command: string; args: string[]; timeoutMs: number };
}

export interface RuntimeStartOutcome {
  status: ContainerRuntimeStatus;
  /** What was launched, or null when nothing was (already up, or no plan). */
  started: RuntimeStartPlan["label"] | null;
  /** Why the engine is still down after everything Atomic may do, for the
   * person: null when it answers or nothing was needed. */
  error: string | null;
}

export interface ColimaStartTiming {
  waitMs?: number;
  retryWaitMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const COLIMA_START_TIMEOUT_MS = 4 * 60_000;
const COLIMA_STOP_TIMEOUT_MS = 60_000;

/** Colima on the profile the docker CLI is pinned to. `colima start` on a
 * running profile is a no-op, so an instance the person started with their
 * own flags is left exactly as it is. */
export function colimaStartPlan(env: NodeJS.ProcessEnv = process.env): RuntimeStartPlan {
  const profile = colimaProfile(env);
  const profileArgs = profile === COLIMA_DEFAULT_PROFILE ? [] : ["--profile", profile];
  return {
    label: "Colima",
    profile,
    start: { command: "colima", args: ["start", ...profileArgs], timeoutMs: COLIMA_START_TIMEOUT_MS },
    stop: { command: "colima", args: ["stop", ...profileArgs], timeoutMs: COLIMA_STOP_TIMEOUT_MS },
  };
}

/** Bring docker back on Colima: start and wait for `docker info`; if it
 * does not answer, start again (retry); then restart the profile (`colima
 * stop`, `colima start`); then give up with a clear error. Without a plan
 * (Colima not installed) it says so on a Mac. Docker Desktop is never
 * opened on any path. */
export async function startColima(plan: RuntimeStartPlan | null, before: ContainerRuntimeStatus, deps: {
  runner: CommandRunner;
  platform: NodeJS.Platform;
  status: () => Promise<ContainerRuntimeStatus>;
} & ColimaStartTiming): Promise<RuntimeStartOutcome> {
  if (!plan) {
    return {
      status: before,
      started: null,
      error: deps.platform === "darwin"
        ? "Docker is not answering and Colima is not installed. Atomic runs the Local VM on Colima only and never opens Docker Desktop: install Colima (brew install colima), then try again."
        : null,
    };
  }
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const quietly = async (step: RuntimeStartPlan["start"]) => {
    // Colima can exit non-zero while its VM is still coming up, and the wait
    // below is the real test; a launch that truly failed times out.
    await deps.runner(step.command, step.args, step.timeoutMs).catch(() => undefined);
  };
  const waitUntilUp = async (ms: number) => {
    const deadline = Date.now() + ms;
    let status = await deps.status();
    while (!status.daemonUp && Date.now() < deadline) {
      await sleep(deps.pollMs ?? 2000);
      status = await deps.status();
    }
    return status;
  };
  await quietly(plan.start);
  let status = await waitUntilUp(deps.waitMs ?? 120_000);
  if (!status.daemonUp) {
    // A VM still booting often answers late.
    await quietly(plan.start);
    status = await waitUntilUp(deps.retryWaitMs ?? 30_000);
  }
  if (!status.daemonUp) {
    // A profile that reads as running but whose socket is dead only comes
    // back after a stop.
    await quietly(plan.stop);
    await quietly(plan.start);
    status = await waitUntilUp(deps.waitMs ?? 120_000);
  }
  const profileFlag = plan.profile === COLIMA_DEFAULT_PROFILE ? "" : ` --profile ${plan.profile}`;
  return {
    status,
    started: plan.label,
    error: status.daemonUp
      ? null
      : `Colima (profile ${plan.profile}) did not answer after a start, a retry and a restart. Run \`colima status${profileFlag}\` to see why; Atomic does not fall back to Docker Desktop.`,
  };
}
