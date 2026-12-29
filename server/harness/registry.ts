// Provider instance registry — port of upstream's ProviderInstanceRegistryLive
// behavior, minus Effect: config map → live instances; unknown driver or
// config-decode failure becomes an UNAVAILABLE SHADOW SNAPSHOT instead of a
// startup failure (that behavior is what makes settings forward/backward
// compatible — do not remove it); dispose tears an instance down without
// touching its siblings.
import { findCliCandidates, loginShellPathReady } from "../env-path.ts";
import { installNpmEngine, npmAvailable, serverInstallFor } from "../engine-install.ts";
import { setupLog } from "../setup-log.ts";
import type {
  AnyProviderDriver,
  EngineInstallProgress,
  InstanceConfigMap,
  InstanceId,
  ProviderAuthenticationStart,
  ProviderAuthenticationStatus,
  ProviderInstance,
  ProviderSnapshot,
} from "../contracts.ts";

export interface ShadowInstance {
  instanceId: InstanceId;
  driverKind: string;
  displayName: string | undefined;
  /** Raw `config.cli` from disk — an override exists only if this is set. */
  cli: string | undefined;
  shadow: true;
  reason: string;
}

export type RegistryEntry =
  | { instanceId: InstanceId; live: ProviderInstance; shadow?: undefined }
  | { instanceId: InstanceId; live?: undefined; shadow: ShadowInstance };

/** The driver's install descriptor plus what this machine can do about it. */
function withServerInstall(install: AnyProviderDriver["install"], npmPresent: boolean): AnyProviderDriver["install"] {
  const server = install ? serverInstallFor(install, npmPresent) : null;
  return server ? { ...install, server } : install;
}

/** The `cli` field off a driver's default config, when it has one — the
 * placeholder an override input shows when nothing is set. */
function cliDefaultOf(driver: AnyProviderDriver | undefined): string | undefined {
  if (!driver) return undefined;
  try {
    const cfg = driver.defaultConfig() as { cli?: unknown };
    return typeof cfg?.cli === "string" ? cfg.cli : undefined;
  } catch {
    return undefined;
  }
}

/** Raw `config.cli` straight from disk — shadow snapshots can't decode, so
 * this is the only faithful way to echo back what was configured. */
function cliOfRaw(raw: unknown): string | undefined {
  const cli = (raw as { cli?: unknown } | undefined)?.cli;
  return typeof cli === "string" && cli ? cli : undefined;
}

/** The longest one engine's check may take before the engine list answers
 * without it. Every engine is checked at once and the list waits for all of
 * them, so one CLI that never answers (a stuck `codex login status`, an
 * antivirus holding a new .exe) must not hold back the whole list: that was
 * the setup wizard's endless "Checking…". The probes themselves are bounded
 * well below this (server/procs.ts runBounded). */
export const SNAPSHOT_TIMEOUT_MS = 40_000;

const lastOutcome = new Map<string, string>();

/** A snapshot, or "unavailable" with a plain reason once `timeoutMs` passes.
 * `key` names the engine instance whose last outcome is remembered: two
 * accounts can share a name ("Ollama Cloud", one with a key, one without),
 * and keyed by name alone they flipped the remembered outcome on every list
 * and logged both lines each refresh. */
export async function boundedSnapshot(
  take: () => Promise<ProviderSnapshot>,
  name: string,
  timeoutMs = SNAPSHOT_TIMEOUT_MS,
  key = name,
): Promise<ProviderSnapshot> {
  let timer: NodeJS.Timeout | undefined;
  const started = Date.now();
  try {
    const snapshot = await Promise.race([
      take(),
      new Promise<ProviderSnapshot>((resolve) => {
        timer = setTimeout(() => resolve({
          state: "unavailable",
          reason: `Atomic could not check ${name}: it did not answer within ${Math.round(timeoutMs / 1000)} seconds. Try again; if it keeps happening, export diagnostics from Settings > General.`,
        }), timeoutMs);
        timer.unref?.();
      }),
    ]);
    const ms = Date.now() - started;
    // Every engine list checks every engine: log a change, or a slow check,
    // not the same "not installed" on every refresh.
    const outcome = snapshot.state === "available" ? "available" : `unavailable: ${snapshot.reason ?? ""}`;
    if (lastOutcome.get(key) !== outcome || ms > 10_000) {
      lastOutcome.set(key, outcome);
      setupLog("detect", snapshot.state === "available" ? `ready${ms > 10_000 ? `, but the check took ${Math.round(ms / 1000)} s` : ""}` : `not ready (checked in ${Math.round(ms / 1000)} s)`, {
        subject: name,
        ...(snapshot.reason ? { detail: snapshot.reason } : {}),
      });
    }
    return snapshot;
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    setupLog("detect", "check failed", { subject: name, detail: reason });
    return { state: "unavailable", reason };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export class ProviderRegistry {
  private byId = new Map<InstanceId, RegistryEntry>();
  /** decoded per-instance `cli` overrides, for describe() — drivers spawn
   * from their own config; this map only reports what was configured */
  private cliByInstance = new Map<InstanceId, string>();
  private driversByKind: Map<string, AnyProviderDriver>;
  /** Where Settings-driven npm installs go; the data directory by default. */
  private readonly enginesBaseDir: string | undefined;
  /** Whether npm is on this machine; injectable because the PATH scan also
   * looks in standard install locations, which tests cannot empty. */
  private readonly npmPresent: () => boolean;

  constructor(drivers: readonly AnyProviderDriver[], options: { enginesBaseDir?: string; npmAvailable?: () => boolean } = {}) {
    this.enginesBaseDir = options.enginesBaseDir;
    this.npmPresent = options.npmAvailable ?? npmAvailable;
    this.driversByKind = new Map(drivers.map((d) => [d.driverKind, d]));
  }

  async load(configs: InstanceConfigMap, decorate?: (instance: ProviderInstance) => ProviderInstance) {
    // Create instances concurrently: a driver's create may probe its CLI with
    // a multi-second timeout, and N slow CLIs must not queue on each other.
    // Each entry resolves to the RegistryEntry it becomes — a create or
    // decode failure stays local to its instance, exactly as before.
    const loaded = await Promise.all(
      Object.entries(configs).map(async ([instanceId, entry]) => {
        const ready = await this.createEntry(instanceId, entry, decorate);
        // Usable as soon as it is ready, not after the slowest CLI.
        this.byId.set(instanceId, ready);
        return ready;
      }),
    );
    // Config order, not completion order: entries()/describe() are the UI's
    // list and must not shuffle when a slow CLI lands last. An entry that a
    // dispose replaced or removed meanwhile is no longer this load's to place.
    for (const entry of loaded) {
      if (this.byId.get(entry.instanceId) !== entry) continue;
      this.byId.delete(entry.instanceId);
      this.byId.set(entry.instanceId, entry);
    }
  }

  private async createEntry(
    instanceId: InstanceId,
    entry: InstanceConfigMap[string],
    decorate?: (instance: ProviderInstance) => ProviderInstance,
  ): Promise<RegistryEntry> {
    // Account edits replace only their own process/session state.
    await this.dispose(instanceId);
    const driver = this.driversByKind.get(entry.driver);
    if (!driver) {
      return {
        instanceId,
        shadow: {
          instanceId,
          driverKind: entry.driver,
          displayName: entry.displayName,
          cli: cliOfRaw(entry.config),
          shadow: true,
          reason: `unknown driver "${entry.driver}" — kept as configured, unavailable here`,
        },
      };
    }
    try {
      const config = entry.config === undefined ? driver.defaultConfig() : driver.decodeConfig(entry.config);
      // Override detection is on the RAW config, never the decoded one:
      // decodeConfig fills in the driver default ("claude", "codex", …),
      // so reading `cli` there would flag every instance as overridden.
      const rawCli = cliOfRaw(entry.config);
      if (rawCli) this.cliByInstance.set(instanceId, rawCli);
      const live = await driver.create({
        instanceId,
        displayName: entry.displayName ?? driver.metadata.displayName,
        environment: entry.environment ?? {},
        enabled: entry.enabled ?? true,
        config,
      });
      return { instanceId, live: decorate ? decorate(live) : live };
    } catch (e) {
      return {
        instanceId,
        shadow: {
          instanceId,
          driverKind: entry.driver,
          displayName: entry.displayName ?? driver.metadata.displayName,
          cli: cliOfRaw(entry.config),
          shadow: true,
          reason: e instanceof Error ? e.message : String(e),
        },
      };
    }
  }

  get(instanceId: InstanceId): ProviderInstance | null {
    return this.byId.get(instanceId)?.live ?? null;
  }

  /** The configured executable for instance-scoped maintenance actions.
   * This deliberately comes from the registry/config, never an HTTP body. */
  cliTarget(instanceId: InstanceId): { driverKind: string; cli: string | null } | null {
    const entry = this.byId.get(instanceId);
    if (!entry) return null;
    const driverKind = entry.shadow?.driverKind ?? entry.live!.driverKind;
    const driver = this.driversByKind.get(driverKind);
    return {
      driverKind,
      cli: this.cliByInstance.get(instanceId) ?? entry.shadow?.cli ?? cliDefaultOf(driver) ?? null,
    };
  }

  entries(): RegistryEntry[] {
    return [...this.byId.values()];
  }

  instances(): ProviderInstance[] {
    return [...this.byId.values()].flatMap((e) => (e.live ? [e.live] : []));
  }

  async refreshModels(instanceId: InstanceId): Promise<boolean> {
    const instance = this.get(instanceId);
    if (!instance) return false;
    await instance.refreshModels?.();
    return true;
  }

  /** A driver's own installer (a managed download) first; otherwise the
   * app's npm prefix, when the driver's install one-liner is an npm package
   * and npm is on PATH. False means Settings has nothing to offer here. */
  async installRuntime(instanceId: InstanceId, onProgress?: (progress: EngineInstallProgress) => void): Promise<boolean> {
    const entry = this.byId.get(instanceId);
    if (!entry) return false;
    if (entry.live?.installRuntime) {
      await entry.live.installRuntime(onProgress);
      return true;
    }
    const driver = this.driversByKind.get(entry.shadow?.driverKind ?? entry.live!.driverKind);
    const server = serverInstallFor(driver?.install, this.npmPresent());
    if (!server) return false;
    await installNpmEngine(server.package, { baseDir: this.enginesBaseDir, cli: cliDefaultOf(driver), onProgress });
    return true;
  }

  async startAuthentication(instanceId: InstanceId): Promise<ProviderAuthenticationStart | null> {
    const instance = this.get(instanceId);
    return instance?.startAuthentication ? instance.startAuthentication() : null;
  }

  async getAuthentication(instanceId: InstanceId, flowId: string): Promise<ProviderAuthenticationStatus | null> {
    const instance = this.get(instanceId);
    return instance?.getAuthentication ? instance.getAuthentication(flowId) : null;
  }

  async completeAuthentication(instanceId: InstanceId, flowId: string, callbackUrl: string): Promise<boolean> {
    const instance = this.get(instanceId);
    if (!instance?.completeAuthentication) return false;
    await instance.completeAuthentication(flowId, callbackUrl);
    return true;
  }

  async cancelAuthentication(instanceId: InstanceId): Promise<boolean> {
    const instance = this.get(instanceId);
    if (!instance?.cancelAuthentication) return false;
    await instance.cancelAuthentication();
    return true;
  }

  /** instance snapshots for the model picker: id, driver, models, health */
  async describe() {
    // The first check after launch waits for the login shell's PATH, so a
    // CLI that only the person's shell setup knows about is not reported
    // missing (the setup wizard's "Claude is not installed" on a Mac that
    // has it). Bounded; every later call answers at once.
    await loginShellPathReady();
    // Multiple instances may share a driver. Scan each default binary once
    // per response instead of repeating filesystem work for every row.
    const candidatesByName = new Map<string, string[]>();
    const candidatesFor = (driver: AnyProviderDriver | undefined): string[] => {
      const name = cliDefaultOf(driver);
      if (!name) return [];
      const cached = candidatesByName.get(name);
      if (cached) return cached;
      const found = findCliCandidates(name);
      candidatesByName.set(name, found);
      return found;
    };
    const npmPresent = this.npmPresent();
    return Promise.all(
      this.entries().map(async (entry) => {
        const driver = this.driversByKind.get(entry.shadow?.driverKind ?? entry.live!.driverKind);
        if (entry.shadow) {
          return {
            instanceId: entry.instanceId,
            driverKind: entry.shadow.driverKind,
            displayName: entry.shadow.displayName ?? entry.shadow.driverKind,
            snapshot: { state: "unavailable", reason: entry.shadow.reason } satisfies ProviderSnapshot,
            models: { default: "", options: [] },
            capabilities: { computerMcp: false, agentsMcp: false, localComputerMcp: false },
            // an unknown driver has no driver record, hence no install path
            access: driver?.metadata.access ?? "subscription",
            install: withServerInstall(driver?.install, npmPresent),
            cli: entry.shadow.cli,
            cliDefault: cliDefaultOf(driver),
            // a shadow is exactly the "your CLI is broken, pick another"
            // case where the detected-path dropdown matters most
            cliCandidates: candidatesFor(driver),
          };
        }
        const inst = entry.live;
        const snapshot = await boundedSnapshot(() => inst.snapshot(), inst.displayName ?? inst.driverKind, SNAPSHOT_TIMEOUT_MS, inst.instanceId);
        return {
          instanceId: inst.instanceId,
          driverKind: inst.driverKind,
          displayName: inst.displayName ?? inst.driverKind,
          snapshot,
          models: inst.models,
          capabilities: {
            computerMcp: inst.adapter.capabilities.computerMcp === true,
            agentsMcp: inst.adapter.capabilities.agentsMcp === true,
            accountsMcp: inst.adapter.capabilities.accountsMcp === true,
            phoneMcp: inst.adapter.capabilities.phoneMcp === true,
            browserMcp: inst.adapter.capabilities.browserMcp === true,
            images: inst.adapter.capabilities.images === true,
            effortLevels: inst.adapter.capabilities.effortLevels,
            modelVariants: inst.adapter.capabilities.modelVariants === true,
            queueing: inst.adapter.capabilities.queueing === true,
            localComputerMcp: inst.adapter.capabilities.localComputerMcp === true,
            cloudComputerMcp: inst.adapter.capabilities.cloudComputerMcp === true,
            approvalReview: inst.reviewPermission !== undefined,
            chatOnly: inst.adapter.capabilities.chatOnly === true,
          },
          access: driver?.metadata.access ?? "subscription",
          install: inst.install ?? withServerInstall(driver?.install, npmPresent),
          authentication: inst.startAuthentication
            ? {
                method: inst.getAuthentication && inst.completeAuthentication
                  ? "paste-code" as const // a link to open, then a code pasted back (Claude)
                  : inst.getAuthentication
                    ? "device-code" as const // a code to enter at the provider's page (Codex)
                    : "browser" as const, // a link and a callback URL (managed engines)
                // the browser may remove the stored sign-in to switch accounts
                signOut: inst.signOut !== undefined,
              }
            : undefined,
          cli: this.cliByInstance.get(inst.instanceId),
          cliDefault: cliDefaultOf(driver),
          // every copy of the driver's default binary on the augmented PATH —
          // the dropdown's "detected" entries. Snapshotted per describe() so a
          // newly installed CLI shows up on the next refresh.
          cliCandidates: candidatesFor(driver),
        };
      }),
    );
  }

  async disposeAll() {
    await Promise.allSettled(this.instances().map((i) => i.dispose()));
    this.byId.clear();
    this.cliByInstance.clear();
  }

  async dispose(instanceId: InstanceId) {
    const entry = this.byId.get(instanceId);
    this.byId.delete(instanceId);
    this.cliByInstance.delete(instanceId);
    await entry?.live?.dispose();
  }
}
