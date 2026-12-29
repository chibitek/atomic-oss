import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { launchVerificationServer, runControlOmb, type VerificationServer } from "../scripts/control-omb.ts";

// Every turn on the fake engine hangs until it is interrupted, so a turn is
// reliably running when settings are saved.
let fixture: VerificationServer;
beforeAll(async () => {
  fixture = await launchVerificationServer({ ...process.env, FAKE_CLAUDE_MODE: "hang" });
}, 30_000);
afterAll(async () => { await fixture?.close(); });

type Message = { tool?: { name?: string } };
type Bot = { id: string; busy?: boolean; threadId?: string; messages?: Message[] };
type ApiBody = { bot: Bot; bots: Bot[] };
type Catalog = { instances: Array<{ instanceId: string; models: { options: Array<{ id: string }> } }> };

const api = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(`${fixture.info.url}${path}`, {
    method, headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() as ApiBody };
};
const log = () => readFileSync(fixture.info.logPath, "utf8");
const botState = async (botId: string) =>
  (await api("GET", "/api/bots?messages=50")).body.bots.find((bot) => bot.id === botId);
const interrupted = (bot: Bot | undefined) =>
  (bot?.messages ?? []).some((message) => message.tool?.name?.includes("provider settings changed"));
const saveConfig = (patch: object) =>
  // A deferred rebuild still running holds the provider-settings lock.
  expect.poll(async () => (await api("PUT", "/api/config", patch)).status, { timeout: 20_000 }).toBe(200);

async function startHungTurn(): Promise<string> {
  const catalog = await runControlOmb(["models", "--url", fixture.info.url]) as Catalog;
  const claude = catalog.instances.find((item) => item.instanceId === "claude")!;
  const { bot } = (await api("POST", "/api/bots", {
    modelSelection: { instanceId: "claude", model: claude.models.options[0].id },
  })).body;
  await expect.poll(async () => (await api("POST", `/api/bots/${bot.id}/messages`, { text: "keep working" })).status,
    { timeout: 20_000 }).toBe(202);
  await expect.poll(async () => (await botState(bot.id))?.busy, { timeout: 10_000 }).toBe(true);
  return bot.id;
}

async function stop(botId: string) {
  await api("POST", `/api/bots/${botId}/interrupt`, {});
  await expect.poll(async () => (await botState(botId))?.busy, { timeout: 10_000 }).toBeFalsy();
}

it("keeps a running turn through a save that adds a provider key, then rebuilds once idle", async () => {
  const botId = await startHungTurn();
  const logStart = log().length;
  await saveConfig({ xai: { key: "xai_deferred_test" } });
  await new Promise((resolve) => setTimeout(resolve, 3_000));

  const running = await botState(botId);
  expect(running?.busy).toBe(true);
  expect(interrupted(running)).toBe(false);
  expect(log().slice(logStart)).toContain("engines rebuild once running turns finish");
  expect(log().slice(logStart)).not.toContain("applying saved settings");

  await stop(botId);
  await expect.poll(() => log().slice(logStart).includes("[fleet] engines rebuilt"), { timeout: 20_000 }).toBe(true);
  expect(log().slice(logStart).match(/applying saved settings/g)).toHaveLength(1);
  expect(interrupted(await botState(botId))).toBe(false);
}, 90_000);

it("ends a running turn at once when a provider key is removed", async () => {
  await saveConfig({ xai: { key: "xai_removed_test" } });
  const botId = await startHungTurn();

  await saveConfig({ xai: { key: "" } });
  const after = await botState(botId);
  expect(after?.busy).toBe(false);
  expect(interrupted(after)).toBe(true);
}, 90_000);
