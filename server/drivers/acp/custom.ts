// Bring-your-own engine: any agent CLI that speaks ACP over stdio plugs in
// as an instance of this driver — no code, one config entry:
//
//   { "instances": { "my-agent": {
//       "driver": "customAcp",
//       "displayName": "My Agent",
//       "config": { "cli": "my-agent acp" } } } }
//
// The `cli` string carries the whole command (wrapper strings resolve via
// splitCliString, so "npx -y some-agent acp" works too). There is no auth
// story on purpose: the user's CLI is expected to be signed in from a
// terminal already, exactly like the qwen harness. Model choice stays
// inside the agent — we advertise a single passthrough id and never pass
// a model on argv, because -m conventions differ per CLI. The exception is
// Atomic Engine (built on Hermes): it also lists this machine's local
// models and selects one over ACP (customAcpModels below).
import { homedir } from "node:os";
import { basename, join } from "node:path";

import { currentAtomicEngineAccounts, listAccountsForClass, writeAtomicEngineAccountsFile } from "../../atomic-engine-accounts.ts";
import { rememberLocalModels } from "../../atomic-engine-local.ts";
import { LocalModelInventory } from "../../local-models-mode.ts";
import { ATOMIC_AUTO_MODEL } from "../../../shared/atomic-auto.ts";
import { atomicEngineAsset } from "../../atomic-engine-release.ts";
import { ATOMIC_ENGINE_MODULE_ARGS, bundledAtomicEngine, installAtomicEngine, managedAtomicEngine, type ManagedAtomicEngine } from "../../atomic-engine-runtime.ts";
import type { EngineInstall, ModelCatalog, ProviderSnapshot } from "../../contracts.ts";
import { findCliCandidates } from "../../env-path.ts";
import { execCli } from "../../procs.ts";
import { withoutUnderSizedLocalModels } from "../hermes-context-floor.ts";
import { decodeInjectId, encodeInjectId, mergeLocalInject } from "../local-inject.ts";
import { createAcpDriver, versionFromProbe, type AcpSupport } from "./core.ts";
import { lockHermesMemory } from "./hermes-memory-lock.ts";
import { ensureHermesInjectProvider, hermesAcpModelId } from "./hermes.ts";

const PASSTHROUGH: ModelCatalog = { default: "agent-default", options: [{ id: "agent-default", label: "Agent default" }] };

/** Atomic Engine is the one custom engine Atomic ships (config.ts, the
 * `atomic-engine` instance running `atomic acp`). It is built on Hermes, so
 * it runs this machine's models the way Hermes does: a named provider in its
 * config.yaml and `session/set_model custom:<host>:<model>`. */
export function isAtomicEngine(instanceId: string, cli: string | undefined): boolean {
  const program = (cli ?? "").trim().split(/\s+/)[0] ?? "";
  return instanceId === "atomic-engine" || basename(program) === "atomic";
}

/** The command Atomic's fleet gives Atomic Engine (server/config.ts). */
export const DEFAULT_ATOMIC_ENGINE_CLI = "atomic acp";

/** Why Atomic Engine is not available, for the engine list and setup. */
export function atomicEngineUnavailableReason(
  instanceId: string,
  cli: string | undefined,
  hasPackage: boolean = atomicEngineAsset() !== null,
): string | undefined {
  if (!isAtomicEngine(instanceId, cli)) return undefined;
  return hasPackage
    ? "Atomic Engine is not installed yet: install it in setup or in Settings > Engines"
    : "Atomic Engine is not available for this computer yet";
}

export interface AtomicEngineLaunchDeps {
  managed?: () => ManagedAtomicEngine | null;
  /** True when the person has their own `atomic` on PATH (an engineer's checkout). */
  onPath?: () => boolean;
}

/** How to start Atomic Engine when Atomic installed it: its own Python with
 * the `atomic` entry point. Null means "run the configured command as is":
 * not Atomic Engine, a customised command, a person's own `atomic` on PATH,
 * or nothing installed (the command then reports itself missing). */
export function atomicEngineLaunch(
  instanceId: string,
  cli: string | undefined,
  deps: AtomicEngineLaunchDeps = {},
): { command: string; args: string[] } | null {
  if (!isAtomicEngine(instanceId, cli) || (cli ?? "").trim() !== DEFAULT_ATOMIC_ENGINE_CLI) return null;
  if ((deps.onPath ?? (() => findCliCandidates("atomic").length > 0))()) return null;
  const bundled = bundledAtomicEngine();
  if (bundled) return { command: bundled.python, args: [...ATOMIC_ENGINE_MODULE_ARGS] };
  const managed = (deps.managed ?? (() => managedAtomicEngine()))();
  return managed ? { command: managed.python, args: [...ATOMIC_ENGINE_MODULE_ARGS] } : null;
}

/** Can this custom engine run here? The configured command answers
 * --version, or for Atomic Engine, Atomic's own install does. */
async function customAcpSnapshot(env: Record<string, string | undefined>, cli: string, instanceId: string): Promise<ProviderSnapshot> {
  const launch = atomicEngineLaunch(instanceId, cli);
  const [command, args, timeout] = launch ? [launch.command, [...launch.args, "--version"], 60_000] : [cli, ["--version"], 8_000];
  const version = await new Promise<string | null>((resolve) => {
    execCli(command, args, { timeout, env: env as NodeJS.ProcessEnv }, (err, stdout, stderr) => resolve(err ? null : versionFromProbe(stdout, stderr)?.split("\n")[0]?.trim() || null));
  });
  if (!version) return { state: "unavailable", reason: atomicEngineUnavailableReason(instanceId, cli) ?? `\`${cli}\` CLI not found` };
  return { state: "available", version, authenticated: true };
}

/** Atomic Engine's home: HERMES_HOME when set, else ~/.atomic. */
function atomicEngineHome(env: Record<string, string | undefined>): string {
  return env.HERMES_HOME || join(env.HOME || env.USERPROFILE || homedir(), ".atomic");
}

/** Atomic Engine runs on the accounts the person signed in to in Atomic
 * (server/atomic-engine-accounts.ts): name them in the child's environment,
 * and keep the secret-free list beside the engine's home for a standalone
 * `atomic`. Any other custom engine is left alone. */
export function applyAtomicEngineAccounts(
  env: Record<string, string | undefined>,
  instanceId: string,
  cli: string | undefined,
  accounts = currentAtomicEngineAccounts,
): void {
  if (!isAtomicEngine(instanceId, cli)) return;
  const current = accounts();
  if (!current) return;
  Object.assign(env, current.env);
  writeAtomicEngineAccountsFile(atomicEngineHome(env), current.accounts);
  // The engine reads the window cap from the host's provider block (LOCAL_CONTEXT_CAP), so register each local rung's host.
  for (const account of current.accounts) {
    if (account.kind === "local" && account.model) try { ensureHermesInjectProvider(encodeInjectId(account.id.replace(/^local-/, ""), account.model), env, atomicEngineHome(env)); } catch { /* the rung still works at the server's own window */ }
  }
}

/** Atomic Engine is Hermes under the hood: its memory is Atomic's too (see
 * lockHermesMemory). Any other custom engine is left alone. */
export function lockAtomicEngineMemory(env: Record<string, string | undefined>, instanceId: string, cli: string | undefined): void {
  if (isAtomicEngine(instanceId, cli)) lockHermesMemory(env, atomicEngineHome(env));
}

/** Atomic Engine's catalog: its own configured model, then every model a
 * local host serves (Ollama, LM Studio, ...), as the other engines list
 * them. Both are Local rows (`custom`), which is the only pane a custom
 * engine's picker shows. Any other custom engine keeps its passthrough id. */
export async function customAcpModels(
  env: Record<string, string | undefined>,
  config: { cli?: string } | undefined,
  instanceId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ModelCatalog> {
  if (!isAtomicEngine(instanceId, config?.cli)) return PASSTHROUGH;
  // One choice with Automatic (shared/atomic-auto.ts): picking it puts the bot on its tier's ladder.
  const own = { default: ATOMIC_AUTO_MODEL, options: [{ id: ATOMIC_AUTO_MODEL, label: "Atomic Engine (Auto)", custom: true }] };
  // Hermes underneath refuses a model under 64k context (drivers/hermes-context-floor.ts).
  const catalog = await withoutUnderSizedLocalModels(await mergeLocalInject(own, env, fetchImpl), env, fetchImpl);
  // The engine's local fallbacks (server/atomic-engine-local.ts): only models its catalog lists, so one Hermes would refuse is never picked.
  const listed = new Set(catalog.options.map((option) => option.id));
  rememberLocalModels((await new LocalModelInventory(fetchImpl).refresh()).filter((model) => listed.has(model.id)));
  return catalog;
}

/** A turn's model on a custom engine: a `host::model` id (only Atomic
 * Engine lists them) registers the host in Atomic Engine's config.yaml. */
export function customAcpTurnModel(model: string | undefined, env: Record<string, string | undefined>): string | undefined {
  if (model && decodeInjectId(model)) ensureHermesInjectProvider(model, env, atomicEngineHome(env));
  return model;
}

const CONFIGURE_HINT =
  'a custom ACP engine needs its command — add "config": { "cli": "<your-agent> acp" } to this instance in config.json, or use Settings → Engines → Set CLI…';

const support: AcpSupport = {
  driverKind: "customAcp",
  displayName: "Custom (ACP)",
  access: "custom",
  // One passthrough id: the agent runs whatever it is configured for.
  // Advertising a made-up catalog would promise switching we cannot do.
  models: PASSTHROUGH,
  resolveModels: (env, config, instanceId) => customAcpModels(env, config, instanceId),
  // Only Atomic Engine lists local models, so only its turns carry a
  // `host::model` id: register the host in its config.yaml, then pick it
  // over the wire once the session exists. Every other id (agent-default)
  // passes through untouched, as before.
  resolveTurnModel: customAcpTurnModel,
  async configureSession({ request, sessionId, turn }) {
    if (!decodeInjectId(turn.model)) return;
    const modelId = hermesAcpModelId(turn.model)!;
    try {
      await request("session/set_model", { sessionId, modelId });
    } catch (error) {
      throw new Error(`Atomic Engine rejected model "${modelId}" via session/set_model: ${(error as Error).message}`);
    }
  },
  // A cold Atomic Engine restores a saved session without its local provider
  // and then posts the prompt to api.anthropic.com: never session/load there.
  freshSessionForLocalModel: true,
  defaultCli: "",
  nativeSource: "custom.acp",
  loginNote: CONFIGURE_HINT,
  // Mode-entering args ride the cli string itself ("fx acp"), so nothing
  // extra here.
  spawnArgs: () => [],
  transformEnv: (env, config, instanceId) => {
    applyAtomicEngineAccounts(env, instanceId, config.cli);
    lockAtomicEngineMemory(env, instanceId, config.cli);
    // Atomic owns session mounts; ambient discovery must not race the same names.
    if (isAtomicEngine(instanceId, config.cli)) env.HERMES_ACP_SKIP_CONFIGURED_MCP = "1";
  },
  // Atomic Engine (Auto) picks the model, so it is told the class this turn
  // asks for: transformEnv, shared with the catalog refresh, knows no turn.
  applyTurnEnv: (env, { engineClass }) => {
    if (engineClass) listAccountsForClass(env, engineClass);
  },
  pickAuthMethod: () => null,
  authFailure: "continue",
  isAuthenticated: () => true,
  resolveCommand: async (_env, config, instanceId) => {
    const launch = atomicEngineLaunch(instanceId, config.cli);
    // the managed engine runs `<python> -m hermes_cli.main acp`
    return launch ? { command: launch.command, args: [...launch.args, "acp"] } : { command: config.cli };
  },
  snapshot: (env, config, instanceId) => customAcpSnapshot(env, config.cli, instanceId),
};

function customDriver(options: AcpSupport): ReturnType<typeof createAcpDriver> {
  const base = createAcpDriver(options);
  return {
    ...base,
    // decodeAcpConfig never throws (a missing cli falls back to defaultCli,
    // which is empty here). Turn every blank-command path into the same
    // teaching shadow row instead of a bare spawn ENOENT at first send.
    decodeConfig(raw: unknown) {
      const decoded = base.decodeConfig(raw);
      if (!decoded.cli.trim()) throw new Error(CONFIGURE_HINT);
      return decoded;
    },
    async create(input: Parameters<typeof base.create>[0]) {
      if (!input.config.cli.trim()) throw new Error(CONFIGURE_HINT);
      const instance = await base.create(input);
      const asset = atomicEngineAsset();
      if (!asset || !isAtomicEngine(input.instanceId, input.config.cli) || input.config.cli.trim() !== DEFAULT_ATOMIC_ENGINE_CLI) return instance;
      // Atomic Engine is installed by Atomic itself, the same way on every OS.
      const install: EngineInstall = {
        managed: { label: "Install Atomic Engine", downloadBytes: asset.bytes },
      };
      return {
        ...instance,
        get models() {
          return instance.models;
        },
        install,
        installRuntime: async (onProgress) => {
          await installAtomicEngine({
            // "verifying" is part of the download as far as setup's progress bar goes
            onProgress: (progress) => onProgress?.({ ...progress, phase: progress.phase === "verifying" ? "downloading" : progress.phase }),
          });
        },
      };
    },
  };
}

export const CustomAcpDriver = customDriver(support);
export const AtomicEngineDriver = customDriver({
  ...support, driverKind: "atomicEngine", displayName: "Atomic Engine", defaultCli: DEFAULT_ATOMIC_ENGINE_CLI,
  // It gives each account 180 s of silence before it moves to its next one, and says nothing over ACP while it does.
  promptIdleMs: 600_000,
  async configureSession(context) {
    await support.configureSession?.(context);
    const modeId = context.turn.approvalMode === "plan" ? "atomic-plan-v1" : "default";
    const reply = await context.request("session/set_mode", { sessionId: context.sessionId, modeId });
    if (modeId === "atomic-plan-v1" && (reply?._meta?.atomicPlanVersion !== 1 || reply?._meta?.mode !== modeId)) {
      throw new Error("Update Atomic Engine before using Plan: this build does not enforce read-only tools");
    }
  },
});
