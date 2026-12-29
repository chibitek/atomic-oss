// Settings → Engines and tiers (docs/chibitek/engine-tiers.md).
//   GET  /api/engine-tiers                 every tier's ladder, with each engine's health
//   PUT  /api/engine-tiers/ladders/:tier   { ladder: LadderEntry[] | null }  (null resets it)
//   PUT  /api/engine-tiers/classes/:tier   { modelClass: "Mezcal" | ... | null }  (null resets it)
//   PUT  /api/engine-tiers/include-free     { includeFree: boolean }  ("Allow free models", docs/specs/free-models-in-auto)
//   PUT  /api/engine-tiers/connection-run-out { connectionRunOut: "ask" | "ask-before-paid" | "keep-going" }
//   GET  /api/engine-tiers/rebalance       per visible bot: current engine, tier, proposals
//   POST /api/engine-tiers/rebalance       { changes: RebalanceChange[] }; only the listed bots change
//   POST   /api/engine-tiers/engines/:instanceId/rest   "Simulate out of tokens": rest it for 10 minutes
//   DELETE /api/engine-tiers/engines/:instanceId/rest   end its rest now
//   POST   /api/engine-tiers/pay-per-use/pause   pause pay-per-use until a subscription is back
//   POST   /api/engine-tiers/pay-per-use/local   run on local models (free) until a subscription is back
//   DELETE /api/engine-tiers/pay-per-use/pause   allow pay-per-use again now (ends a pause or local mode)
//   POST   /api/engine-tiers/pay-per-use/keep-going   the person chose "Keep going" on the notice
// Ordinary settings (admin scope by path), but never from a bot: a request
// that presents a bot's internal capability token is refused.
import type { IncomingMessage } from "node:http";
import { ATOMIC_AUTO_RUNG, DEFAULT_CONNECTION_RUN_OUT, isBotTier, isConnectionRunOutPolicy, isModelClass, MODEL_CLASSES, type BotTier,
  type LadderEntry, type ModelClass, type RebalanceChange, type RebalanceResult } from "../../shared/engine-tiers.ts";
import type { ModelSelection } from "../../shared/wire.ts";
import type { EngineCandidate } from "../harness-import/engine-policy.ts";
import { botTier, checkedLadder, needsDelegation, needsWorkspaceFiles, resolveLadder, rebalanceRow, withLadder, withTierClass, type EngineTiersConfig, type LadderContext } from "../engine-tiers.ts";
import { engineTiersView, type EngineRestView } from "../engine-tiers-view.ts";
import type { RequestAuth } from "../request-auth.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface EngineTierBot {
  id: string;
  name: string;
  title: string;
  soul?: string;
  description?: string;
  builtin?: string;
  chiefOfStaff?: boolean;
  tier?: BotTier;
  enginePin?: boolean;
  modelClass?: ModelClass;
  repoIds?: readonly string[];
  modelSelection: ModelSelection;
}

export interface EngineTierRouteDeps {
  /** config.json's raw `engineTiers`. */
  engineTiers(): unknown;
  /** Persist the complete new `engineTiers` value. */
  saveEngineTiers(value: EngineTiersConfig): void;
  /** Each tier's generated ladder for the classes as they stand
   * (docs/chibitek/engine-tiers.md, "Model classes"), before a person's edits. */
  defaults(engineTiers: unknown): Readonly<Record<BotTier, readonly LadderEntry[]>>;
  /** Freshly described engines, policy refusals removed. */
  candidates(): Promise<EngineCandidate[]>;
  /** The bots this requester may see, archived ones left out. */
  bots(auth: RequestAuth): EngineTierBot[];
  /** Hosted workspaces choose models centrally; tiers do not apply. */
  disabled(): boolean;
  /** The request carries a bot's internal capability token. */
  fromBot(req: IncomingMessage): boolean;
  /** Per-bot refusals a turn would apply: policy, approval level. */
  refuse(botId: string): LadderContext["refuse"];
  busy(botId: string): boolean;
  /** Durable tier change (Store.setEngineTier); returns false when the bot is gone. */
  apply(botId: string, change: { tier: BotTier; enginePin: boolean; modelClass?: ModelClass; modelSelection?: ModelSelection }): boolean;
  /** Resting engines (server/engine-rest.ts), for health and history. */
  rests(): EngineRestView;
  /** Rest an installed engine as if it ran out of tokens (reason
   * "simulated"); false when there is no such engine. */
  simulateRest(instanceId: string): boolean;
  /** End an engine's rest now. */
  clearRest(instanceId: string): void;
  /** Pause pay-per-use until the soonest subscription is back (false when
   * no pay-per-use episode is open), or allow it again. */
  pausePayPerUse(): boolean;
  /** Run turns on local models (free) until a subscription is back; false
   * when no pay-per-use episode is open. */
  useLocalModels(): boolean | Promise<boolean>;
  resumePayPerUse(): void;
  /** The person chose "Keep going"; false when no pay-per-use episode is open. */
  keepGoingPayPerUse?(): boolean;
}

const MAX_CHANGES = 500;

export function createEngineTierRoutes(deps: EngineTierRouteDeps): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (path !== "/api/engine-tiers" && !path.startsWith("/api/engine-tiers/")) return PASS;
    if (method !== "GET" && deps.fromBot(req)) return json(res, 403, { error: "Bots cannot change engine tiers" });
    const disabled = () => json(res, 409, { error: "Engine tiers do not apply on a hosted workspace: its models are chosen centrally" });

    const view = async () => engineTiersView(deps.engineTiers(), await deps.candidates(), deps.rests(), deps.defaults(deps.engineTiers()));

    if (path === "/api/engine-tiers" && method === "GET") {
      if (deps.disabled()) return json(res, 200, { ...engineTiersView(deps.engineTiers(), [], undefined, deps.defaults(deps.engineTiers())), disabled: true });
      return json(res, 200, await view());
    }

    const restPath = path.match(/^\/api\/engine-tiers\/engines\/([\w.-]{1,200})\/rest$/);
    if (restPath && (method === "POST" || method === "DELETE")) {
      if (deps.disabled()) return disabled();
      const instanceId = restPath[1]!;
      if (method === "POST") {
        if (!deps.simulateRest(instanceId)) return json(res, 404, { error: "no such engine" });
      } else deps.clearRest(instanceId);
      return json(res, 200, await view());
    }

    if (path === "/api/engine-tiers/pay-per-use/pause" && (method === "POST" || method === "DELETE")) {
      if (deps.disabled()) return disabled();
      if (method === "POST" && !deps.pausePayPerUse()) return json(res, 409, { error: "Atomic is not using pay-per-use keys right now" });
      if (method === "DELETE") deps.resumePayPerUse();
      return json(res, 200, await view());
    }
    if (path === "/api/engine-tiers/pay-per-use/keep-going" && method === "POST") {
      if (deps.disabled()) return disabled();
      if (!deps.keepGoingPayPerUse?.()) return json(res, 409, { error: "Atomic is not using pay-per-use keys right now" });
      return json(res, 200, { ok: true });
    }
    if (path === "/api/engine-tiers/pay-per-use/local" && method === "POST") {
      if (deps.disabled()) return disabled();
      if (!(await deps.useLocalModels())) return json(res, 409, { error: "Atomic is not using pay-per-use keys right now" });
      return json(res, 200, await view());
    }

    const ladderPath = path.match(/^\/api\/engine-tiers\/ladders\/([\w-]+)$/);
    if (ladderPath && method === "PUT") {
      if (deps.disabled()) return disabled();
      const tier = ladderPath[1];
      if (!isBotTier(tier)) return json(res, 404, { error: "no such tier" });
      const body = await readBody(req);
      if (!body || typeof body !== "object" || Array.isArray(body) || !Object.hasOwn(body, "ladder") || Object.keys(body).length !== 1) {
        return json(res, 400, { error: "send { ladder: [...] }, or { ladder: null } to reset this tier" });
      }
      let ladder: LadderEntry[] | null = null;
      if (body.ladder !== null) {
        const checked = checkedLadder(body.ladder);
        if (!checked.ok) return json(res, 400, { error: checked.error });
        ladder = checked.ladder;
      }
      deps.saveEngineTiers(withLadder(deps.engineTiers(), tier, ladder, deps.defaults(deps.engineTiers())));
      return json(res, 200, await view());
    }

    const classPath = path.match(/^\/api\/engine-tiers\/classes\/([\w-]+)$/);
    if (classPath && method === "PUT") {
      if (deps.disabled()) return disabled();
      const tier = classPath[1];
      if (!isBotTier(tier)) return json(res, 404, { error: "no such tier" });
      const body = await readBody(req);
      const value = body && typeof body === "object" && !Array.isArray(body) && Object.keys(body).length === 1 ? body.modelClass : undefined;
      if (value !== null && !isModelClass(value)) {
        return json(res, 400, { error: `send { modelClass: ${MODEL_CLASSES.map((name) => `"${name}"`).join(" | ")} }, or { modelClass: null } to reset this tier` });
      }
      deps.saveEngineTiers(withTierClass(deps.engineTiers(), tier, value as ModelClass | null));
      return json(res, 200, await view());
    }

    if (path === "/api/engine-tiers/include-free" && method === "PUT") {
      if (deps.disabled()) return disabled();
      const body = await readBody(req);
      const value = body && typeof body === "object" && !Array.isArray(body) && Object.keys(body).length === 1 ? body.includeFree : undefined;
      if (typeof value !== "boolean") return json(res, 400, { error: "send { includeFree: boolean }" });
      // Off drops the key: config.json holds JSON values only, so undefined is refused.
      const { includeFree: _was, ...rest } = (deps.engineTiers() as EngineTiersConfig | undefined) ?? { ladders: {} };
      deps.saveEngineTiers(value ? { ...rest, includeFree: true } : rest);
      return json(res, 200, await view());
    }

    if (path === "/api/engine-tiers/connection-run-out" && method === "PUT") {
      if (deps.disabled()) return disabled();
      const body = await readBody(req);
      const value = body && typeof body === "object" && !Array.isArray(body) && Object.keys(body).length === 1 ? body.connectionRunOut : undefined;
      if (!isConnectionRunOutPolicy(value)) return json(res, 400, { error: 'send { connectionRunOut: "ask" | "ask-before-paid" | "keep-going" }' });
      const { connectionRunOut: _was, ...rest } = (deps.engineTiers() as EngineTiersConfig | undefined) ?? { ladders: {} };
      deps.saveEngineTiers(value === DEFAULT_CONNECTION_RUN_OUT ? rest : { ...rest, connectionRunOut: value });
      return json(res, 200, await view());
    }

    if (path === "/api/engine-tiers/move-to-atomic" && method === "POST") {
      if (deps.disabled()) return disabled();
      const body = await readBody(req).catch(() => undefined);
      const includePinned = Boolean(body && typeof body === "object" && !Array.isArray(body) && (body as Record<string, unknown>).includePinned === true);
      const candidates = await deps.candidates();
      const result: RebalanceResult = { applied: [], skipped: [] };
      for (const bot of deps.bots(auth)) {
        const skip = (reason: string) => result.skipped.push({ botId: bot.id, reason });
        if (bot.enginePin && !includePinned) { skip("pinned; keeping your choice"); continue; }
        if (deps.busy(bot.id)) { skip("working; try again when it finishes"); continue; }
        const tier = botTier(bot);
        const { choice } = resolveLadder([ATOMIC_AUTO_RUNG], bot.modelSelection, {
          candidates, needsDelegation: needsDelegation(tier, bot), needsWorkspaceFiles: needsWorkspaceFiles(tier, bot), refuse: deps.refuse(bot.id),
        });
        if (!choice) { skip("Atomic Engine is not available for this bot"); continue; }
        if (!deps.apply(bot.id, { tier, enginePin: false, ...(bot.modelClass ? { modelClass: bot.modelClass } : {}), modelSelection: choice.selection })) {
          skip("no such bot"); continue;
        }
        result.applied.push(bot.id);
      }
      return json(res, 200, result);
    }

    if (path === "/api/engine-tiers/rebalance" && method === "GET") {
      if (deps.disabled()) return disabled();
      const candidates = await deps.candidates();
      const defaults = deps.defaults(deps.engineTiers());
      return json(res, 200, { bots: deps.bots(auth).map((bot) => rebalanceRow(bot, deps.engineTiers(), candidates, deps.refuse(bot.id), defaults)) });
    }

    if (path === "/api/engine-tiers/rebalance" && method === "POST") {
      if (deps.disabled()) return disabled();
      const body = await readBody(req);
      const changes = body && typeof body === "object" && !Array.isArray(body) ? body.changes : undefined;
      if (!Array.isArray(changes) || changes.length > MAX_CHANGES || changes.some((change) => !isChange(change))) {
        return json(res, 400, { error: `changes must be a list of up to ${MAX_CHANGES} { botId, tier, pin, modelSelection? } entries` });
      }
      const candidates = await deps.candidates();
      const visible = new Map(deps.bots(auth).map((bot) => [bot.id, bot]));
      const result: RebalanceResult = { applied: [], skipped: [] };
      for (const change of changes as RebalanceChange[]) {
        const bot = visible.get(change.botId);
        const skip = (reason: string) => result.skipped.push({ botId: change.botId, reason });
        if (!bot || result.applied.includes(bot.id)) { skip("no such bot"); continue; }
        if (bot.builtin === "chibi" && change.tier !== "orchestrator") { skip("Chibi is always the orchestrator"); continue; }
        if (deps.busy(bot.id)) { skip("working; try again when it finishes"); continue; }
        const row = rebalanceRow(bot, deps.engineTiers(), candidates, deps.refuse(bot.id), deps.defaults(deps.engineTiers()));
        let proposal: { instanceId: string; model: string } | null = row.proposals[change.tier];
        let pin = change.pin;
        if (change.modelSelection) {
          // A local model picked by hand: one this bot can use, and it pins.
          const local = row.localOptions?.find((option) => option.instanceId === change.modelSelection!.instanceId && option.model === change.modelSelection!.model);
          if (!local || local.blocked) { skip("this bot cannot use that local model"); continue; }
          proposal = local;
          pin = true;
        }
        if (pin && !proposal) { skip("nothing on this tier's ladder is ready"); continue; }
        const same = proposal && proposal.instanceId === bot.modelSelection.instanceId && proposal.model === bot.modelSelection.model;
        const modelSelection = proposal && !same ? { instanceId: proposal.instanceId, model: proposal.model } : undefined;
        if (!deps.apply(bot.id, { tier: change.tier, enginePin: pin, ...(modelSelection ? { modelSelection } : {}) })) {
          skip("no such bot");
          continue;
        }
        result.applied.push(bot.id);
      }
      return json(res, 200, result);
    }

    return json(res, 404, { error: "not found" });
  };
}

function isChange(value: unknown): value is RebalanceChange {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const change = value as Record<string, unknown>;
  const selection = change.modelSelection as Record<string, unknown> | undefined;
  return Object.keys(change).every((key) => ["botId", "tier", "pin", "modelSelection"].includes(key)) &&
    typeof change.botId === "string" && /^[\w-]{1,128}$/.test(change.botId) &&
    isBotTier(change.tier) && typeof change.pin === "boolean" &&
    (selection === undefined || (typeof selection === "object" && selection !== null &&
      typeof selection.instanceId === "string" && typeof selection.model === "string"));
}
