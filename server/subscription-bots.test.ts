import { describe, expect, it } from "vitest";

import {
  accountKey, bestProviderModel, hostDefaultModel, planSubscriptionBots, providerAccounts, providerAllows, providerModels, subscriptionAccount,
  subscriptionAccountState, subscriptionBotsConfig, type AccountFacts, type SubscriptionCandidate,
} from "./subscription-bots.ts";
import { personalBotViolation, sameSideOfPersonalLine } from "./personal-bot.ts";
import {
  accountLabelRemainder, claudeMcpServerRule, companyFromEmail, isSubscriptionBot, subscriptionBotName, subscriptionProvider,
  subscriptionStopLine,
} from "../shared/subscription-bots.ts";
import type { ModelClass } from "../shared/engine-tiers.ts";
import { parseClaudeMcpList, parseClaudeMcpLocalNames } from "./claude-account-connectors.ts";

const engine = (instanceId: string, driverKind: string, extra: Partial<SubscriptionCandidate> = {}): SubscriptionCandidate => ({
  instanceId, driverKind, displayName: extra.displayName ?? instanceId,
  snapshot: { state: "available", authenticated: true, ...extra.snapshot },
  models: extra.models ?? { default: "", options: [] },
  ...(extra.billing ? { billing: extra.billing } : {}),
});

const facts = (owners: Record<string, "company" | "personal"> = {}, managed: string[] = []): AccountFacts => ({
  owner: (id) => owners[id] ?? "company",
  companyManaged: (id) => managed.includes(id),
});

const claude = subscriptionProvider("claude")!;
const gemini = subscriptionProvider("gemini")!;

describe("which accounts get a bot", () => {
  it("each provider's own harness on a subscription, never an API key, the gateway or the Atomic Engine", () => {
    const f = facts({}, ["chibitek-gateway"]);
    expect(subscriptionAccount(engine("claude", "claudeAgent"), f)?.id).toBe("claude");
    expect(subscriptionAccount(engine("codex", "codex"), f)?.id).toBe("chatgpt");
    expect(subscriptionAccount(engine("antigravity", "antigravityAgent"), f)?.id).toBe("gemini");
    expect(subscriptionAccount(engine("grok", "grokAgent"), f)?.id).toBe("grok");
    expect(subscriptionAccount(engine("kimi", "kimiAgent"), f)?.id).toBe("kimi");
    expect(subscriptionAccount(engine("qwen", "qwenAgent"), f)?.id).toBe("qwen");
    expect(subscriptionAccount(engine("cursor", "cursorAgent"), f)?.id).toBe("cursor");
    // An Anthropic API account runs the Claude engine but is billed per use.
    expect(subscriptionAccount(engine("anthropic-1", "claudeAgent", { billing: "payPerUse" }), f)).toBeUndefined();
    expect(subscriptionAccount(engine("claude-key", "claudeAgent", { snapshot: { state: "available", authenticated: true, account: { method: "api-key" } } }), f)).toBeUndefined();
    expect(subscriptionAccount(engine("chibitek-gateway", "codex"), f)).toBeUndefined();
    expect(subscriptionAccount(engine("atomic-engine", "customAcp"), f)).toBeUndefined();
    for (const driver of ["ollamaCloud", "opencodeGo", "openai-compat", "droidAgent", "hermesAgent", "piAgent", "grok", "mistral"]) {
      expect(subscriptionAccount(engine("x", driver), f)).toBeUndefined();
    }
  });

  it("makes a Mistral bot for Mistral Vibe, a MiniMax bot only for an M Plan key, a Z.ai bot only on the GLM Coding Plan", () => {
    const f = facts();
    expect(subscriptionAccount(engine("vibe", "vibeAgent"), f)?.id).toBe("mistral");
    // The MiniMax engine on a pay-per-use key, or one not added as an account, is not the plan.
    expect(subscriptionAccount(engine("minimax", "minimax"), f)).toBeUndefined();
    expect(subscriptionAccount(engine("minimax-key", "minimax", { billing: "payPerUse" }), f)).toBeUndefined();
    expect(subscriptionAccount(engine("minimax-plan", "minimax", { billing: "subscription" }), f)?.id).toBe("minimax");
    // Hermes lists a plan key's models as zai: with host zai-coding-plan (hermesZaiPlanHosts).
    const plan = engine("hermes", "hermesAgent", { models: { default: "zai:glm-5.3", options: [
      { id: "zai:glm-5.3", provider: "zai-coding-plan" }, { id: "zai:glm-5.3-flash", provider: "zai-coding-plan" }, { id: "openrouter:x/y", provider: "openrouter" },
    ] } });
    expect(subscriptionAccount(plan, f)?.id).toBe("zai");
    expect(providerModels(subscriptionProvider("zai")!, plan)).toEqual(["zai:glm-5.3", "zai:glm-5.3-flash"]);
    const zaiKey = engine("hermes", "hermesAgent", { models: { default: "zai:glm-5.3", options: [{ id: "zai:glm-5.3", provider: "zai" }] } });
    expect(subscriptionAccount(zaiKey, f)).toBeUndefined();
    const planned = planSubscriptionBots({
      config: subscriptionBotsConfig(undefined), names: ["Chibi"], personalAllowed: true, facts: f,
      candidates: [engine("vibe", "vibeAgent"), engine("minimax-plan", "minimax", { billing: "subscription" }), plan],
    });
    expect(planned.map((entry) => [entry.name, entry.subscription.provider])).toEqual([["Mistral", "mistral"], ["MiniMax", "minimax"], ["Z.ai GLM", "zai"]]);
  });
});

describe("Nous Research through Hermes", () => {
  const nousModels = { default: "hermes-default", options: [
    { id: "hermes-default", provider: "nous" }, { id: "nous:Hermes-4-405B" }, { id: "nous:nousresearch/hermes-4-70b" }, { id: "nous:openai/gpt-6-sol" },
  ] };
  const nousHermes = engine("hermes", "hermesAgent", { models: nousModels });

  it("gives a Hermes signed in to Nous Portal a Nous Research bot, and keeps OpenRouter Hermes out", () => {
    const f = facts();
    expect(subscriptionAccount(nousHermes, f)?.id).toBe("nous");
    expect(subscriptionAccount(engine("hermes", "hermesAgent", { models: { default: "", options: [{ id: "openrouter:qwen/qwen3.8-max" }] } }), f)).toBeUndefined();
    // A Nous Portal listing of other companies' models is still a Nous Research
    // account (Erick, 2026-10-23): it serves them on the Nous subscription.
    expect(subscriptionAccount(engine("hermes", "hermesAgent", { models: { default: "", options: [{ id: "nous:openai/gpt-6-sol" }] } }), f)?.id).toBe("nous");
    const planned = planSubscriptionBots({ config: subscriptionBotsConfig(undefined), names: ["Chibi"], personalAllowed: true, facts: f, candidates: [nousHermes] });
    expect(planned.map((plan) => [plan.name, plan.subscription.provider])).toEqual([["Nous Research", "nous"]]);
  });

  it("limits the bot to every model Nous Portal serves on that account, and nothing else", () => {
    const nous = subscriptionProvider("nous")!;
    // Not the config sentinel (it names no host in its id) and not another host's model.
    const mixed = engine("hermes", "hermesAgent", { models: { ...nousModels, options: [...nousModels.options, { id: "kimi-coding:kimi-k3" }, { id: "openrouter:z-ai/glm-5.3" }] } });
    expect(providerModels(nous, mixed)).toEqual(["nous:Hermes-4-405B", "nous:nousresearch/hermes-4-70b", "nous:openai/gpt-6-sol"]);
    const bot = { subscription: { instanceId: "hermes", provider: "nous", owner: "company" } };
    expect(providerAllows(bot, mixed, facts(), "nous:Hermes-4-405B")).toBe(true);
    expect(providerAllows(bot, mixed, facts(), "nous:openai/gpt-6-sol")).toBe(true);
    expect(providerAllows(bot, mixed, facts(), "kimi-coding:kimi-k3")).toBe(false);
    expect(providerAllows(bot, mixed, facts(), "openrouter:z-ai/glm-5.3")).toBe(false);
    expect(providerAllows(bot, mixed, facts(), "hermes-default")).toBe(false);
    expect(providerAllows(bot, engine("claude", "claudeAgent"), facts())).toBe(false);
  });

  it("starts the bot on the account's first Nous model: the Hermes default when it is on Nous", () => {
    const nous = subscriptionProvider("nous")!;
    // resolveHermesModels lists config.yaml's Nous default first among the nous: ids.
    const kimiThroughNous = engine("hermes", "hermesAgent", { models: { default: "hermes-default", options: [
      { id: "hermes-default", provider: "nous" }, { id: "nous:moonshotai/kimi-k3" }, { id: "nous:z-ai/glm-5.2" },
    ] } });
    expect(hostDefaultModel(nous, kimiThroughNous)).toBe("nous:moonshotai/kimi-k3");
    expect(hostDefaultModel(nous, nousHermes)).toBe("nous:Hermes-4-405B");
    // A provider that is its own harness keeps its frontier pick.
    expect(hostDefaultModel(subscriptionProvider("claude")!, engine("claude", "claudeAgent"))).toBeUndefined();
  });
});

describe("making the bots", () => {
  const base ={ config: subscriptionBotsConfig(undefined), names: ["Chibi"], personalAllowed: true };

  it("makes one bot per signed-in account, named for the provider", () => {
    const planned = planSubscriptionBots({
      ...base, facts: facts(),
      candidates: [engine("claude", "claudeAgent"), engine("codex", "codex"), engine("kimi", "kimiAgent", { snapshot: { state: "available", authenticated: false } })],
    });
    expect(planned.map((plan) => [plan.name, plan.subscription])).toEqual([
      ["Claude", { instanceId: "claude", provider: "claude", owner: "company" }],
      ["ChatGPT", { instanceId: "codex", provider: "chatgpt", owner: "company" }],
    ]);
  });

  it("several accounts of one provider each get their own bot, told apart by their label or owner", () => {
    const planned = planSubscriptionBots({
      ...base, facts: facts({ "claude-2": "personal" }),
      candidates: [
        engine("claude", "claudeAgent", { snapshot: { state: "available", authenticated: true, account: { email: "erick@example.invalid", organization: "Chibitek" } } }),
        engine("claude-2", "claudeAgent", { displayName: "Claude subscription" }),
        engine("claude-3", "claudeAgent", { displayName: "Claude Side project" }),
      ],
    });
    expect(planned.map((plan) => plan.name)).toEqual(["Claude (Chibitek)", "Claude (Personal)", "Claude (Side project)"]);
    expect(planned[1]!.subscription.owner).toBe("personal");
  });

  it("is idempotent: an account that had a bot never gets a second, even after the bot was deleted", () => {
    const candidates = [engine("claude", "claudeAgent"), engine("codex", "codex")];
    const first = planSubscriptionBots({ ...base, facts: facts(), candidates });
    const config = subscriptionBotsConfig({ made: Object.fromEntries(first.map((plan) => [plan.key, `bot-${plan.subscription.instanceId}`])) });
    expect(planSubscriptionBots({ ...base, config, facts: facts(), candidates })).toEqual([]);
    // Signing in again (signed out, then in) changes nothing either.
    const signedOut = [engine("claude", "claudeAgent", { snapshot: { state: "available", authenticated: false } })];
    expect(planSubscriptionBots({ ...base, config, facts: facts(), candidates: signedOut })).toEqual([]);
  });

  it("an account moved across the personal line gets a bot on its new side; the old one stays", () => {
    const config = subscriptionBotsConfig({ made: { [accountKey("claude", "company")]: "bot-1" } });
    const planned = planSubscriptionBots({ ...base, config, facts: facts({ claude: "personal" }), candidates: [engine("claude", "claudeAgent")], names: ["Claude"] });
    expect(planned.map((plan) => [plan.key, plan.name])).toEqual([["claude:personal", "Claude (Personal)"]]);
  });

  it("makes no personal bot while the organisation turns personal bots off", () => {
    const planned = planSubscriptionBots({ ...base, personalAllowed: false, facts: facts({ mine: "personal" }), candidates: [engine("mine", "codex"), engine("codex", "codex")] });
    expect(planned.map((plan) => plan.subscription.instanceId)).toEqual(["codex"]);
  });

  it("never repeats a name, and is never named Chibi", () => {
    expect(subscriptionBotName({ provider: claude, owner: "company", siblings: false }, ["claude"])).toBe("Claude 2");
    expect(subscriptionBotName({ provider: claude, owner: "company", siblings: false, email: "a@b.com" }, ["Claude"])).toBe("Claude (a@b.com)");
    expect(subscriptionBotName({ provider: claude, owner: "company", siblings: false, accountLabel: "Chibi" }, [])).toBe("Claude (Chibi)");
  });

  it("reads labels and company names plainly", () => {
    expect(accountLabelRemainder(claude, "Claude subscription")).toBeUndefined();
    expect(accountLabelRemainder(claude, "Claude (company)")).toBe("Company");
    expect(accountLabelRemainder(claude, "Claude Work")).toBe("Work");
    expect(accountLabelRemainder(subscriptionProvider("chatgpt")!, "ChatGPT (Codex)")).toBeUndefined();
    expect(accountLabelRemainder(gemini, "Antigravity")).toBeUndefined();
    expect(companyFromEmail("erick.grau@example.invalid")).toBe("Chibitek");
    expect(companyFromEmail("someone@gmail.com")).toBeUndefined();
    expect(subscriptionBotName({ provider: claude, owner: "company", siblings: true, organization: "someone@x.com's Organization", email: "me@acme.io" }, [])).toBe("Claude (Acme)");
    expect(subscriptionBotName({ provider: claude, owner: "company", siblings: true }, [])).toBe("Claude (Company)");
  });
});

describe("pinned to its provider", () => {
  const bot = { subscription: { instanceId: "claude-personal", provider: "claude", owner: "personal" } };
  const owners = facts({ "claude-personal": "personal", "claude-personal-2": "personal" }, ["gateway"]);

  it("never runs on another provider, the Atomic Engine, the gateway, an API key or the other side of the personal line", () => {
    expect(providerAllows(bot, engine("claude-personal", "claudeAgent"), owners)).toBe(true);
    expect(providerAllows(bot, engine("claude-personal-2", "claudeAgent"), owners)).toBe(true);
    expect(providerAllows(bot, engine("claude", "claudeAgent"), owners)).toBe(false);
    expect(providerAllows(bot, engine("codex", "codex"), facts({ codex: "personal" }))).toBe(false);
    expect(providerAllows(bot, engine("atomic-engine", "customAcp"), owners)).toBe(false);
    expect(providerAllows(bot, engine("gateway", "claudeAgent"), owners)).toBe(false);
    expect(providerAllows(bot, engine("anthropic", "claudeAgent", { billing: "payPerUse" }), facts({ anthropic: "personal" }))).toBe(false);
    // Any other bot is not touched by this rule.
    expect(providerAllows({}, engine("codex", "codex"), owners)).toBe(true);
  });

  it("fails over to the same provider's other accounts on its side only, its own first", () => {
    const candidates = [engine("codex", "codex"), engine("claude", "claudeAgent"), engine("claude-personal-2", "claudeAgent"), engine("claude-personal", "claudeAgent")];
    expect(providerAccounts(bot, candidates, owners).map((candidate) => candidate.instanceId)).toEqual(["claude-personal", "claude-personal-2"]);
    const company = { subscription: { instanceId: "claude", provider: "claude", owner: "company" } };
    expect(providerAccounts(company, candidates, owners).map((candidate) => candidate.instanceId)).toEqual(["claude"]);
  });

  it("offers only the provider's own models on an engine that serves others too", () => {
    const antigravity = engine("antigravity", "antigravityAgent", { models: { default: "gemini-3.5-pro", options: [
      { id: "gemini-3.5-pro" }, { id: "gemini-3.5-flash" }, { id: "claude-sonnet-5" }, { id: "gpt-oss-120b" },
    ] } });
    expect(providerModels(gemini, antigravity)).toEqual(["gemini-3.5-pro", "gemini-3.5-flash"]);
    const geminiBot = { subscription: { instanceId: "antigravity", provider: "gemini", owner: "company" } };
    expect(providerAllows(geminiBot, antigravity, facts(), "claude-sonnet-5")).toBe(false);
    expect(providerAllows(geminiBot, antigravity, facts(), "gemini-3.5-flash")).toBe(true);
  });
});

describe("its model", () => {
  const classes: Record<string, ModelClass> = { "claude-fable-5": "Mezcal", "claude-opus-5": "Plata", "claude-sonnet-5": "Reposado", "claude-haiku-5": "Añejo" };
  const account = engine("claude", "claudeAgent", { models: { default: "claude-sonnet-5", options: Object.keys(classes).map((id) => ({ id })) } });
  const pick = (wanted: ModelClass, candidate = account) => bestProviderModel({ provider: claude, candidate, wanted, classOf: (model) => classes[model] });

  it("is the best its account offers for the job, within the provider", () => {
    expect(pick("Mezcal")).toBe("claude-fable-5");
    expect(pick("Plata")).toBe("claude-opus-5");
    expect(pick("Reposado")).toBe("claude-sonnet-5");
  });

  it("steps down a class, then up, when the account lacks the one asked for", () => {
    const noFable = engine("claude", "claudeAgent", { models: { default: "claude-sonnet-5", options: [{ id: "claude-sonnet-5" }, { id: "claude-haiku-5" }] } });
    expect(pick("Mezcal", noFable)).toBe("claude-sonnet-5");
    const haikuOnly = engine("claude", "claudeAgent", { models: { default: "", options: [{ id: "claude-opus-5" }] } });
    expect(pick("Añejo", haikuOnly)).toBe("claude-opus-5");
  });

  it("skips a resting model for the next one in its class before stepping down", () => {
    const two = engine("claude", "claudeAgent", { models: { default: "claude-sonnet-5", options: [{ id: "claude-fable-5" }, { id: "claude-fable-5-1" }, { id: "claude-opus-5" }] } });
    const graded: Record<string, ModelClass> = { ...classes, "claude-fable-5-1": "Mezcal" };
    const usable = (model: string) => model !== "claude-fable-5";
    expect(bestProviderModel({ provider: claude, candidate: two, wanted: "Mezcal", classOf: (model) => graded[model], ranked: ["claude-fable-5", "claude-fable-5-1"], usable })).toBe("claude-fable-5-1");
    expect(bestProviderModel({ provider: claude, candidate: account, wanted: "Mezcal", classOf: (model) => classes[model], usable })).toBe("claude-opus-5");
  });

  it("falls back to the account's default with nothing graded", () => {
    expect(bestProviderModel({ provider: claude, candidate: account, wanted: "Plata", classOf: () => undefined })).toBe("claude-sonnet-5");
  });
});

describe("its account's state and stop line", () => {
  const sub = { instanceId: "claude", provider: "claude" as const, owner: "company" as const };
  it("says ready, signed out, moved or removed", () => {
    expect(subscriptionAccountState(sub, [engine("claude", "claudeAgent")], facts())).toBe("ready");
    expect(subscriptionAccountState(sub, [engine("claude", "claudeAgent", { snapshot: { state: "available", authenticated: false } })], facts())).toBe("signed-out");
    expect(subscriptionAccountState(sub, [engine("claude", "claudeAgent")], facts({ claude: "personal" }))).toBe("moved");
    expect(subscriptionAccountState(sub, [], facts())).toBe("removed");
  });

  it("stops with one plain line that names the provider and offers Chibi", () => {
    const time = () => "3:00 PM";
    expect(subscriptionStopLine({ botName: "Claude", provider: "Claude", until: 1 }, time))
      .toBe("Claude is resting until 3:00 PM. It only uses Claude, so you can wait or hand this to Chibi.");
    expect(subscriptionStopLine({ botName: "ChatGPT", provider: "ChatGPT", signedOut: true }, time))
      .toBe("ChatGPT is signed out of ChatGPT. Sign in again to keep going, or hand this to Chibi.");
  });
});

describe("ownership and privacy", () => {
  const privateBot = { id: "p", name: "Sunny", personal: true };
  const claudePersonal = { id: "cp", name: "Claude (Personal)", personal: true, subscription: { instanceId: "c2", provider: "claude", owner: "personal" } };
  const chatgptPersonal = { id: "gp", name: "ChatGPT (Personal)", personal: true, subscription: { instanceId: "g2", provider: "chatgpt", owner: "personal" } };
  const chibi = { id: "chibi", name: "Chibi", chiefOfStaff: true };
  const claudeCompany = { id: "cc", name: "Claude", subscription: { instanceId: "c1", provider: "claude", owner: "company" } };

  it("personal subscription bots sit beside the one Personal Bot under its rules", () => {
    expect(isSubscriptionBot(claudePersonal)).toBe(true);
    expect(personalBotViolation([privateBot, claudePersonal, chatgptPersonal, chibi, claudeCompany])).toBeUndefined();
    expect(personalBotViolation([privateBot, { ...privateBot, id: "q" }])).toBeDefined();
    expect(personalBotViolation([claudePersonal, { ...chatgptPersonal, section: "Sales" }])).toBeDefined();
    expect(personalBotViolation([{ ...chibi, peers: ["cp"] }, claudePersonal])).toBeDefined();
  });

  it("company bots (Chibi included) never reach a personal bot; personal bots reach no one", () => {
    expect(sameSideOfPersonalLine(chibi, claudeCompany)).toBe(true);
    expect(sameSideOfPersonalLine(chibi, claudePersonal)).toBe(false);
    expect(sameSideOfPersonalLine(claudePersonal, chibi)).toBe(false);
    expect(sameSideOfPersonalLine(claudePersonal, privateBot)).toBe(false);
    expect(sameSideOfPersonalLine(claudePersonal, claudePersonal)).toBe(true);
  });
});

describe("Connected via Claude", () => {
  it("names a connector's server the way Claude Code prefixes its tools", () => {
    expect(claudeMcpServerRule("claude.ai Slack")).toBe("mcp__claude_ai_Slack");
    expect(claudeMcpServerRule("claude.ai Intuit QuickBooks")).toBe("mcp__claude_ai_Intuit_QuickBooks");
    expect(claudeMcpServerRule("plugin:github:github")).toBe("mcp__plugin_github_github");
  });

  it("tells the account's connectors from this Mac's own Claude Code servers in `claude mcp list`", () => {
    const output = [
      "Checking MCP server health...",
      "",
      "claude.ai Slack: https://mcp.slack.com/mcp - ✓ Connected",
      "claude.ai Intuit QuickBooks: https://quickbooks.mcp.intuit.com/mcp - ! Needs authentication",
      "filesystem: npx -y @modelcontextprotocol/server-filesystem /tmp - ✓ Connected",
      "plugin:github:github: https://api.githubcopilot.com/mcp/ (HTTP) - ✗ Failed to connect",
    ].join("\n");
    expect(parseClaudeMcpList(output).map((connector) => connector.name)).toEqual(["Slack", "Intuit QuickBooks"]);
    expect(parseClaudeMcpLocalNames(output)).toEqual(["filesystem", "plugin:github:github"]);
  });
});
