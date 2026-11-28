import { existsSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer } from "../scripts/control-omb.ts";
import { removeTempDir } from "./testing/cleanup.ts";

it("Chief creation uses the workspace default or a validated explicit model without inheriting permissions", async () => {
  const temp = mkdtempSync(join(tmpdir(), "omb-create-model-"));
  const gate = join(temp, "finish");
  const fixture = await launchVerificationServer({ FAKE_CLAUDE_MODE: "slow", FAKE_CLAUDE_SLOW_FINISH_GATE: gate }, undefined, undefined, undefined, undefined, undefined, ["codex"]);
  const api = async (method: string, path: string, body?: unknown, expected = 200, token?: string) => {
    const response = await fetch(fixture.info.url + path, { method,
      headers: { "content-type": "application/json", origin: fixture.info.url,
        ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const result = await response.json() as any;
    expect(response.status, JSON.stringify(result)).toBe(expected);
    return result;
  };
  try {
    const instances = (await api("GET", "/api/instances")).instances;
    const claude = instances.find((item: any) => item.instanceId === "claude");
    const codex = instances.find((item: any) => item.instanceId === "codex");
    const defaultModel = { instanceId: "codex", model: codex.models.default, effort: "low" };
    await api("PATCH", "/api/config", { defaultModelSelection: defaultModel });
    const chiefModel = { instanceId: "claude", model: claude.models.default };
    const chief = (await api("POST", "/api/bots", { name: "Chief", section: "Design", modelSelection: chiefModel }, 201)).bot;
    await api("PATCH", `/api/bots/${chief.id}`, { chiefOfStaff: true });
    // A bot named after an engine runs on it, pinned, unless the caller pinned a model.
    const codexHarness = { instanceId: "codex", model: codex.models.default };
    const namedCodex = (await api("POST", "/api/bots", { name: "Codex", section: "Tools", modelSelection: chiefModel, enginePin: false }, 201)).bot;
    expect(namedCodex).toMatchObject({ modelSelection: codexHarness, enginePin: true });
    const pinnedCodex = (await api("POST", "/api/bots", { name: "codex", section: "Tools", modelSelection: chiefModel }, 201)).bot;
    expect(pinnedCodex).toMatchObject({ modelSelection: chiefModel, enginePin: true });
    const reviewer = (await api("POST", "/api/bots", { name: "Codex Reviewer", section: "Tools", modelSelection: chiefModel, enginePin: false }, 201)).bot;
    expect(reviewer.modelSelection).toEqual(chiefModel);
    await api("POST", `/api/bots/${chief.id}/messages`, { text: "Prepare a specialist." }, 202);
    await expect.poll(() => existsSync(fixture.fixtureDumpPath), { timeout: 15_000 }).toBe(true);
    const dump = JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8"));
    let token = dump.mcpConfig.mcpServers.agents.env.OMB_COMMS_TOKEN;
    const create = (name: string, modelSelection?: unknown, expected = 201) => api("POST", "/api/internal/create-bot", {
      fromBotId: chief.id, fromThreadId: chief.threadId, name,
      role: "Specialist", instructions: "Complete assigned work.",
      ...(modelSelection === undefined ? {} : { modelSelection }),
    }, expected, token);
    const first = await create("Default specialist");
    // No model named: the bot gets a tier and follows its ladder; the
    // workspace default is its fallback.
    expect(first).toMatchObject({ modelSelection: defaultModel, tier: "writing", enginePin: false });
    const explicit = { instanceId: "claude", model: claude.models.options.find((item: any) => item.id !== claude.models.default).id, effort: "low" };
    const second = await create("Chosen specialist", explicit);
    // A model the Chief names is pinned.
    expect(second).toMatchObject({ modelSelection: explicit, tier: "writing", enginePin: true });
    const researcher = await create("Market research");
    expect(researcher).toMatchObject({ tier: "research", enginePin: false });
    const bots = (await api("GET", "/api/bots")).bots;
    // The Chief was created with a named model (pinned) and orchestrates.
    expect(bots.find((bot: any) => bot.id === chief.id)).toMatchObject({ modelSelection: chiefModel, tier: "orchestrator", enginePin: true });
    for (const [id, modelSelection] of [[first.id, defaultModel], [second.id, explicit]]) {
      expect(bots.find((bot: any) => bot.id === id)).toMatchObject({
        section: "Design", modelSelection, autoApprove: false, approvePeerComms: false,
      });
    }
    for (const invalid of [null, {}, { instanceId: "missing", model: "missing" },
      { ...explicit, model: "not-in-catalog" }, { ...explicit, effort: "invalid" },
      { ...explicit, variant: "a-variant" }]) {
      await create("Invalid specialist", invalid, 400);
    }
    expect((await api("GET", "/api/bots")).bots.length).toBe(bots.length);
    await create("Third specialist");
    await create("Fourth specialist", undefined, 429);
    writeFileSync(gate, "finish");
    await expect.poll(async () => !(await api("GET", "/api/bots")).bots.find((bot: any) => bot.id === chief.id).busy, { timeout: 20_000 }).toBe(true);
    await create("Expired authority", undefined, 401);
    // Changing the config revokes old capabilities. A fresh authorized turn
    // sees the new default; previously created bots keep their selected models.
    await api("PATCH", "/api/config", { defaultModelSelection: explicit });
    unlinkSync(gate);
    unlinkSync(fixture.fixtureDumpPath);
    await api("POST", `/api/bots/${chief.id}/messages`, { text: "Prepare the next specialist." }, 202);
    await expect.poll(() => existsSync(fixture.fixtureDumpPath), { timeout: 15_000 }).toBe(true);
    token = JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8")).mcpConfig.mcpServers.agents.env.OMB_COMMS_TOKEN;
    expect((await create("Updated default specialist")).modelSelection).toEqual(explicit);
    expect(await create("Codex")).toMatchObject({ modelSelection: codexHarness, enginePin: true });
    expect((await api("GET", "/api/bots")).bots.find((bot: any) => bot.id === first.id).modelSelection).toEqual(defaultModel);
  } finally {
    writeFileSync(gate, "finish");
    await fixture.close();
    await removeTempDir(temp);
  }
}, 60_000);
