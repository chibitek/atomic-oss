// Mistral Vibe: Mistral's own coding agent, run as `vibe-acp` (the ACP mode
// Mistral ships beside `vibe` for editors such as Zed and JetBrains). A Vibe
// Pro or Team plan signs in through Vibe's delegated browser sign-in
// (server/drivers/vibe-login.ts), and every turn draws on that plan's
// allowance (docs.mistral.ai/vibe/code/cli/api-keys-profiles). A Mistral API
// key the person saved elsewhere never reaches Vibe: PROVIDER_CREDENTIAL_ENV
// strips MISTRAL_API_KEY from the child, so a pay-per-use key cannot quietly
// stand in for the plan.
import type { ModelCatalog, ProviderDriver, ProviderInstance } from "../../contracts.ts";
import { PROVIDER_CREDENTIAL_ENV, stripControlPlaneEnv, WORKSPACE_CREDENTIAL_ENV } from "../../config.ts";
import { augmentedPath } from "../../env-path.ts";
import { VibeLoginController, vibeSignedIn, vibeSignInState } from "../vibe-login.ts";
import { createAcpDriver, type AcpConfig, type AcpSupport } from "./core.ts";
import { assertEffectiveModeNotLooser } from "../../../shared/approval-readback.ts";

export const VIBE_DRIVER_KIND = "vibeAgent";

/** Vibe's own model aliases (vibe/core/config/vibe_schema.py, 3.x): Medium
 * 3.5 is its default, a 256K-context model Mistral tunes for coding. */
const MODELS: ModelCatalog = {
  default: "mistral-medium-3.5",
  options: [{ id: "mistral-medium-3.5", label: "Mistral Medium 3.5", contextWindow: 262_144 }],
};

/** Vibe's built-in agents (vibe/core/agents/models.py) for each approval
 * level: Full is `auto-approve`, Auto is `smart-approve` (Vibe classifies each
 * tool call and asks only for risky ones), Edits is `accept-edits`, and every
 * other level is `ask`, so a session Vibe saved in a looser mode never
 * carries into an Ask turn. */
/** The "mode" option's current value in a set_config_option reply, if any. */
export function vibeReportedMode(reply: unknown): string | null {
  const options = (reply as { configOptions?: unknown } | null)?.configOptions;
  if (!Array.isArray(options)) return null;
  const mode = options.find((option) => option && typeof option === "object" && (option as { id?: unknown }).id === "mode") as { currentValue?: unknown } | undefined;
  return typeof mode?.currentValue === "string" ? mode.currentValue : null;
}

export function vibeSessionMode(fullAuto: boolean, approvalMode: string | undefined): "auto-approve" | "smart-approve" | "accept-edits" | "ask" {
  if (fullAuto) return "auto-approve";
  if (approvalMode === "auto") return "smart-approve";
  if (approvalMode === "edits") return "accept-edits";
  return "ask";
}

/** Vibe's sign-in check spawns `vibe-acp`; ask it at most once a minute. */
const SIGNED_IN_TTL_MS = 60_000;
const signedInCache = new Map<string, { at: number; value: boolean }>();

function cachedSignedIn(key: string, check: () => Promise<boolean>): Promise<boolean> {
  const hit = signedInCache.get(key);
  if (hit && Date.now() - hit.at < SIGNED_IN_TTL_MS) return Promise.resolve(hit.value);
  return check().then((value) => {
    signedInCache.set(key, { at: Date.now(), value });
    return value;
  });
}

const support: AcpSupport = {
  driverKind: VIBE_DRIVER_KIND,
  displayName: "Mistral Vibe",
  models: MODELS,
  defaultCli: "vibe-acp",
  nativeSource: "vibe.acp",
  loginNote: "Mistral Vibe is not signed in: choose Sign in with Mistral on its engine card",
  // Mistral's own installer (it installs uv, then mistral-vibe). Not a
  // vendorScript: mistral.ai redirects it to raw.githubusercontent.com, a host
  // vendor-install.ts cannot pin to Mistral. Mistral targets macOS and Linux;
  // on Windows Vibe needs uv first, so the docs page is the way in there.
  install: {
    command: {
      darwin: "curl -LsSf https://mistral.ai/vibe/install.sh | bash",
      linux: "curl -LsSf https://mistral.ai/vibe/install.sh | bash",
    },
    docsUrl: "https://docs.mistral.ai/vibe/code/cli/install-setup",
  },
  spawnArgs: () => [],
  selectModel: { configId: "model" },
  // Sign-in is the delegated browser flow on the engine card, never a
  // prompt in the middle of a turn: no authenticate call is made. The
  // sign-in gate is requireAuthenticationBeforeSpawn (Vibe's own
  // `_auth/status`), so the handshake continues without one; "fail" here
  // stopped every turn of a signed-in Vibe with loginNote.
  pickAuthMethod: () => null,
  authFailure: "continue",
  requireAuthenticationBeforeSpawn: true,
  // A missing `vibe-acp` passes this gate on purpose: the spawn then says it
  // is not installed, where loginNote would have blamed the sign-in. The
  // engine list never asks here without a CLI (snapshot probes it first).
  isAuthenticated: (env, config, instanceId) =>
    cachedSignedIn(`${instanceId}:${env.VIBE_HOME ?? ""}`, async () => (await vibeSignInState(config.cli || "vibe-acp", env as NodeJS.ProcessEnv)) !== "signed-out"),
  async configureSession({ request, sessionId, config, turn }) {
    const value = vibeSessionMode(config.fullAuto, turn.approvalMode);
    let reply: unknown;
    try {
      reply = await request("session/set_config_option", { sessionId, configId: "mode", value });
    } catch (e) {
      throw new Error(`Mistral Vibe rejected permission mode "${value}": ${(e as Error).message}. Update Mistral Vibe (3.0 or newer).`);
    }
    // The reply carries the config options as applied: the mode must not
    // come back looser than asked (shared/approval-readback.ts).
    assertEffectiveModeNotLooser("Mistral Vibe", "vibeAgent", value, vibeReportedMode(reply));
  },
  buildPromptText: (turn) => (turn.system ? `${turn.system}\n\n${turn.text}` : turn.text),
};

const base = createAcpDriver(support);

/** The env `vibe-acp` gets for sign-in: the same rules as a turn's child
 * (core.ts childEnv), so sign-in and turns read one Vibe home. */
function loginEnv(environment: Record<string, string | undefined>, config: AcpConfig, instanceId: string): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = { ...process.env, ...environment, PATH: augmentedPath() };
  for (const key of [...PROVIDER_CREDENTIAL_ENV, ...WORKSPACE_CREDENTIAL_ENV]) delete env[key];
  stripControlPlaneEnv(env);
  support.transformEnv?.(env, config, instanceId);
  return env as NodeJS.ProcessEnv;
}

export const VibeAgentDriver: ProviderDriver<AcpConfig> = {
  ...base,
  async create(input): Promise<ProviderInstance> {
    const instance = await base.create(input);
    const env = () => loginEnv(input.environment, input.config, input.instanceId);
    const cli = () => input.config.cli || "vibe-acp";
    const forget = () => {
      for (const key of signedInCache.keys()) if (key.startsWith(`${input.instanceId}:`)) signedInCache.delete(key);
    };
    const login = new VibeLoginController({
      cli,
      environment: env,
      signedIn: () => vibeSignedIn(cli(), env()),
      onChanged: async () => forget(),
    });
    return {
      ...instance,
      get models() { return instance.models; },
      startAuthentication: () => login.start(),
      getAuthentication: (flowId) => login.get(flowId),
      cancelAuthentication: () => login.cancel(),
      signOut: () => login.signOut(),
      async dispose() {
        await login.dispose();
        await instance.dispose();
      },
    };
  },
};
