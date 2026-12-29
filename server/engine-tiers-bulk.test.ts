import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { createEngineTierRoutes, type EngineTierBot, type EngineTierRouteDeps } from "./routes/engine-tiers.ts";
import { DEFAULT_LADDERS } from "../shared/engine-tiers.ts";
import type { RequestAuth } from "./request-auth.ts";

const bot = (id: string, extra: Partial<EngineTierBot> = {}): EngineTierBot => ({
  id, name: id, title: "", tier: "writing", modelSelection: { instanceId: "claude", model: "claude-opus-5" }, ...extra,
});
function setup(bots: EngineTierBot[]) {
  const apply = vi.fn(() => true);
  const deps: EngineTierRouteDeps = {
    engineTiers: () => ({}), saveEngineTiers: () => {}, defaults: () => DEFAULT_LADDERS,
    rests: () => ({ rest: () => undefined, history: () => [], payPerUse: () => [] }),
    simulateRest: () => false, clearRest: () => {}, pausePayPerUse: () => false, useLocalModels: () => false, resumePayPerUse: () => {},
    disabled: () => false, fromBot: () => false, bots: () => bots, busy: (id: string) => id === "busy",
    refuse: (id: string) => id === "restricted" ? () => "unavailable" as const : undefined,
    candidates: async () => [{ instanceId: "atomic-engine", driverKind: "customAcp", displayName: "Atomic Engine",
      snapshot: { state: "available", authenticated: true }, capabilities: { agentsMcp: true },
      models: { default: "atomic/auto", options: [{ id: "atomic/auto", label: "Auto" }] } }], apply,
  };
  const call = async () => {
    const json = vi.fn();
    await createEngineTierRoutes(deps)({ req: {} as IncomingMessage, res: {} as ServerResponse,
      url: new URL("http://localhost/api/engine-tiers/move-to-atomic"), path: "/api/engine-tiers/move-to-atomic",
      method: "POST", auth: {} as RequestAuth, json, readBody: async () => ({}) });
    return json.mock.calls[0];
  };
  return { deps, apply, call };
}
describe("explicit bulk move to Atomic Engine", () => {
  it("preserves classes and skips pinned, busy and refused bots", async () => {
    const { call, apply } = setup([bot("eligible", { modelClass: "Plata" }), bot("pinned", { enginePin: true }), bot("busy"), bot("restricted")]);
    const response = await call();
    expect(response[1]).toBe(200);
    expect(response[2].applied).toEqual(["eligible"]);
    expect(response[2].skipped.map((entry: { botId: string }) => entry.botId)).toEqual(["pinned", "busy", "restricted"]);
    expect(apply).toHaveBeenCalledExactlyOnceWith("eligible", { tier: "writing", enginePin: false, modelClass: "Plata", modelSelection: { instanceId: "atomic-engine", model: "atomic/auto" } });
  });
  it("does not change anything when Atomic Engine is unavailable", async () => {
    const { deps, call, apply } = setup([bot("eligible")]);
    deps.candidates = async () => [];
    expect((await call())[2].applied).toEqual([]);
    expect(apply).not.toHaveBeenCalled();
  });
  it.each(["bot", "hosted"])("refuses %s callers before applying changes", async (kind) => {
    const { deps, call, apply } = setup([bot("eligible")]);
    if (kind === "bot") deps.fromBot = () => true;
    else deps.disabled = () => true;
    expect((await call())[1]).toBe(kind === "bot" ? 403 : 409);
    expect(apply).not.toHaveBeenCalled();
  });
});
