// Real server, fake Claude CLI and a loopback OpenAI-compatible provider:
// the bundled Ponytail add-on reaches Claude as a plugin folder and every
// other engine as rules in its system prompt, exactly once, following the
// workspace switch, the tier default and each bot's own choice.
import { createServer } from "node:http";
import { readFileSync, rmSync } from "node:fs";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";

const MARKER = "PONYTAIL MODE ACTIVE — level: full";
const occurrences = (text: string, needle: string) => text.split(needle).length - 1;

it("applies the Ponytail add-on on Claude and on an API engine, with the switch, the tier default and per-bot overrides", async () => {
  const systems: string[] = [];
  const upstream = createServer(async (req, res) => {
    if (req.url === "/v1/models") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body) as { messages: Array<{ role: string; content?: string }> };
    systems.push(request.messages.find((message) => message.role === "system")?.content ?? "");
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "Done." }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const address = upstream.address();
  if (!address || typeof address === "string") throw new Error("fixture provider address missing");
  const fixture = await launchVerificationServer(process.env);
  const dump = `${fixture.info.dataDir}/fake-claude-dump.json`;
  const api = async (method: string, path: string, body?: unknown, status = 200) => {
    const response = await fetch(`${fixture.info.url}${path}`, {
      method, headers: { "content-type": "application/json", origin: fixture.info.url },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const value = await response.json() as any;
    expect(response.status, `${method} ${path}: ${JSON.stringify(value)}`).toBe(status);
    return value;
  };
  const cli = (...args: string[]) => runControlOmb([...args, "--url", fixture.info.url]) as Promise<any>;
  const turn = async (botId: string) => {
    await cli("send", "--bot", botId, "--text", "hello");
    const settled = await cli("wait", "--bot", botId, "--timeout", "20");
    expect(settled.status, JSON.stringify(settled)).toBe("settled");
  };
  /** One Claude turn: its --plugin-dir values and how often its system prompt carries the rules. */
  const claude = async (botId: string) => {
    rmSync(dump, { force: true });
    await turn(botId);
    const { argv, systemPrompt } = JSON.parse(readFileSync(dump, "utf8")) as { argv: string[]; systemPrompt?: string };
    return { plugins: argv.flatMap((arg, index) => arg === "--plugin-dir" ? [argv[index + 1]!] : []), rules: occurrences(systemPrompt ?? "", MARKER) };
  };
  /** One API-engine turn: how often its system message carries the rules. */
  const apiEngine = async (botId: string) => {
    const before = systems.length;
    await turn(botId);
    expect(systems.length).toBeGreaterThan(before);
    return occurrences(systems[before]!, MARKER);
  };
  try {
    await api("PATCH", "/api/config", { openaiCompat: { key: "synthetic-fixture-key", url: `http://127.0.0.1:${address.port}/v1`, model: "fixture-model" } });
    const { bots } = await api("GET", "/api/bots?messages=0");
    const chief = bots.find((bot: any) => bot.chiefOfStaff);
    const engineer = (await api("POST", "/api/bots", { name: "Builder", title: "Engineer", tier: "engineering" }, 201)).bot;
    const writer = (await api("POST", "/api/bots", { name: "Scribe", title: "Writer", tier: "writing" }, 201)).bot;
    const apiEngineer = (await api("POST", "/api/bots", { name: "Coder", title: "Engineer", tier: "engineering" }, 201)).bot;
    const apiWriter = (await api("POST", "/api/bots", { name: "Author", title: "Writer", tier: "writing" }, 201)).bot;
    for (const bot of [apiEngineer, apiWriter]) {
      await cli("set-model", "--bot", bot.id, "--instance", "openaiCompat", "--model", "fixture-model");
      await api("PATCH", `/api/bots/${bot.id}`, { enginePin: true });
    }
    expect((await api("GET", "/api/config")).addons).toMatchObject({
      ponytail: { enabled: true },
      rtk: { enabled: true },
      "github-threat-recon": { enabled: true },
      "ui-skills": { enabled: false },
      skillspector: { enabled: false },
    });

    expect((await api("GET", "/api/config")).addons).not.toHaveProperty("reticle");
    const retired = await fetch(`${fixture.info.url}/api/addons/reticle/install`, {
      method: "POST", headers: { origin: fixture.info.url, "content-type": "application/json" }, body: "{}",
    });
    expect(retired.status).toBe(404);

    // on by default: engineering bots only; Claude by plugin, the API engine by rules
    expect(await claude(engineer.id)).toEqual({ plugins: [expect.stringMatching(/ponytail$/)], rules: 0 });
    expect(await claude(writer.id)).toEqual({ plugins: [], rules: 0 });
    expect(await claude(chief.id)).toEqual({ plugins: [], rules: 0 });
    expect(await apiEngine(apiEngineer.id)).toBe(1);
    expect(await apiEngine(apiWriter.id)).toBe(0);

    // a bot's own Off wins over the switch
    await api("PATCH", `/api/bots/${apiEngineer.id}`, { addons: { ponytail: "off" } });
    expect(await apiEngine(apiEngineer.id)).toBe(0);
    await api("PATCH", `/api/bots/${apiEngineer.id}`, { addons: null });
    await api("PATCH", `/api/bots/${apiEngineer.id}`, { addons: { ponytail: "sometimes" } }, 400);

    // switched off for the workspace: gone everywhere, except a bot set to On
    await api("PATCH", "/api/config", { addons: { ponytail: false } });
    expect((await api("GET", "/api/config")).addons.ponytail).toEqual({ enabled: false });
    expect(await claude(engineer.id)).toEqual({ plugins: [], rules: 0 });
    expect(await apiEngine(apiEngineer.id)).toBe(0);
    await api("PATCH", `/api/bots/${apiWriter.id}`, { addons: { ponytail: "on" } });
    await api("PATCH", `/api/bots/${writer.id}`, { addons: { ponytail: "on" } });
    expect(await apiEngine(apiWriter.id)).toBe(1);
    expect(await claude(writer.id)).toEqual({ plugins: [expect.stringMatching(/ponytail$/)], rules: 0 });
  } finally {
    await fixture.close();
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
}, 180_000);
