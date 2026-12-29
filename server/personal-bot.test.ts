import { setCollaborationReader } from "./peer-roster.ts";
// The Private Bot's rules, as pure functions (server/personal-bot.ts), and
// how the shared ladder walk, failover and roster read them.
import { beforeEach, afterEach, describe, expect, it } from "vitest";

import {
  PRIVATE_BOT_DENIED_INTERNAL_PATHS, PersonalBotMdm, connectionsFor, engineOwner, migrateEngineOwners, ownerAllows, ownerPickRefusal, personalBotPatchRefusal,
  privateBotAccounts, privateBotInternalRefusal,
  personalBotViolation, personalConfig, privateChibiLinkAudit, privateChibiLinked, sameSideOfPersonalLine, setPrivateChibiLinkReader,
  withChibiLink, withEngineOwner, withPersonalConnection, withUseLocalModels, withoutEngineOwner,
} from "./personal-bot.ts";
import {
  PERSONAL_BOT_REFUSALS, PRIVATE_BOT_LINK_PROMPT, PRIVATE_BOT_PROMPT, chibiPrivateBotLinkPrompt, personalBotNameError, personalStopLine, privateBotPrompt,
} from "../shared/personal-bot.ts";
import { chiefOfStaffSystemPrompt } from "./chief-of-staff.ts";
import { resolveFailover, resolveLadder, type LadderContext } from "./engine-tiers.ts";
import type { EngineCandidate } from "./harness-import/engine-policy.ts";
import { canContactTeamOf, canReachPeer, peerAllowed, reachablePeers, resolveTeammate, type RosterMember } from "./peer-roster.ts";
import { isUsageOwnerFilter, usageForOwner, type UsageRow } from "./usage-ledger.ts";
import { parseCreate } from "./routes/personal-bot.ts";
import { parseManagedPreferences } from "../electron/managed-prefs.mjs";

const candidate = (instanceId: string, driverKind: string, extra: Partial<EngineCandidate> = {}): EngineCandidate => ({
  instanceId, driverKind, displayName: instanceId,
  snapshot: { state: "available", authenticated: true } as EngineCandidate["snapshot"],
  models: { default: `${instanceId}-model`, options: [{ id: `${instanceId}-model`, label: instanceId }] } as EngineCandidate["models"],
  capabilities: { agentsMcp: true },
  ...extra,
});

describe("account owners", () => {
  it("migrates every existing account to company, once, and never touches one already tagged", () => {
    const first = migrateEngineOwners({ engineOwners: { mine: "personal" } }, ["claude", "codex", "mine"], 1_000);
    expect(first).toMatchObject({ engineOwners: { claude: "company", codex: "company", mine: "personal" }, ownersMigratedAt: 1_000 });
    expect(migrateEngineOwners(first, ["claude", "brand-new"], 2_000)).toBeUndefined();
    // a config with no `personal` section at all: everything is company
    expect(migrateEngineOwners(undefined, ["claude"], 5)).toMatchObject({ engineOwners: { claude: "company" } });
  });

  it("reads an untagged account as company, and the company connection as company whatever is stored", () => {
    const config = personalConfig({ engineOwners: { codex: "personal", gateway: "personal" } });
    expect(engineOwner(config, "claude", false)).toBe("company");
    expect(engineOwner(config, "codex", false)).toBe("personal");
    expect(engineOwner(config, "gateway", true)).toBe("company");
  });

  it("reads a hand-edited value leniently", () => {
    expect(personalConfig({ engineOwners: { a: "boss", b: "personal", "bad id!": "personal" }, connections: { mcpServers: ["x", 4, "x"] }, useLocalModels: "yes" }))
      .toEqual({ engineOwners: { b: "personal" }, connections: { mcpServers: ["x"], accounts: [] }, useLocalModels: false, readWorkMemory: true, chibiLink: true });
    expect(personalConfig("nope")).toEqual({ engineOwners: {}, connections: { mcpServers: [], accounts: [] }, useLocalModels: false, readWorkMemory: true, chibiLink: true });
    // "Let my Private Bot and Chibi talk" is on unless the person turned it off.
    expect(personalConfig({ chibiLink: "no" }).chibiLink).toBe(true);
    expect(personalConfig({ chibiLink: false }).chibiLink).toBe(false);
  });

  it("changes one tag, forgets a removed account, marks connections and the local switch", () => {
    const tagged = withEngineOwner(undefined, "codex-2", "personal");
    expect(tagged.engineOwners).toEqual({ "codex-2": "personal" });
    expect(withoutEngineOwner(tagged, "codex-2").engineOwners).toEqual({});
    const marked = withPersonalConnection(undefined, "mcpServers", "my-notes", true);
    expect(marked.connections.mcpServers).toEqual(["my-notes"]);
    expect(withPersonalConnection(marked, "mcpServers", "my-notes", false).connections.mcpServers).toEqual([]);
    expect(withUseLocalModels(undefined, true).useLocalModels).toBe(true);
    expect(withChibiLink(undefined, false).chibiLink).toBe(false);
    expect(withChibiLink({ chibiLink: false, useLocalModels: true }, true)).toMatchObject({ chibiLink: true, useLocalModels: true });
  });
});

describe("rules 1 and 2: who runs on what", () => {
  const personalBot = { personal: true };
  const companyBot = {};

  it("Company and Personal are labels, not walls: every bot may run on either (Erick, 2026-10-24)", () => {
    expect(ownerAllows(personalBot, { owner: "personal" }, false)).toBe(true);
    expect(ownerAllows(personalBot, { owner: "company" }, false)).toBe(true);
    expect(ownerAllows(companyBot, { owner: "company" }, false)).toBe(true);
    expect(ownerAllows(companyBot, { owner: "personal" }, false)).toBe(true);
  });

  it("company-managed compute is permitted without changing its owner", () => {
    expect(ownerAllows(personalBot, { owner: "personal", companyManaged: true }, true)).toBe(true);
    expect(ownerAllows(personalBot, { owner: "company", companyManaged: true, localModel: true }, true)).toBe(true);
  });

  it("a model this Mac serves only when the person turned local AI on", () => {
    expect(ownerAllows(personalBot, { owner: "company", localModel: true }, false)).toBe(false);
    expect(ownerAllows(personalBot, { owner: "company", localModel: true }, true)).toBe(true);
    // the switch is the Private Bot's alone; a company bot is not gated by it
    expect(ownerAllows(companyBot, { owner: "personal", localModel: true }, false)).toBe(true);
  });

  it("a manual pick is refused only for the Private Bot's local models without the opt-in", () => {
    expect(ownerPickRefusal(personalBot, { owner: "company" }, false)).toBeUndefined();
    expect(ownerPickRefusal(companyBot, { owner: "personal" }, false)).toBeUndefined();
    expect(ownerPickRefusal(personalBot, { owner: "personal" }, false)).toBeUndefined();
    expect(ownerPickRefusal(personalBot, { owner: "company", localModel: true }, false)).toMatch(/free local AI/);
  });

  it("counts Personal accounts and subscriptions of either owner for Settings > Private Bot", () => {
    const owners: Record<string, "company" | "personal"> = { "claude-gmail": "personal", grok: "personal" };
    const owner = (id: string) => owners[id] ?? "company";
    // Erick's report: a Claude account named "Personal" but tagged Company, two Personal ones, a key and the Computer.
    const counts = privateBotAccounts([
      { instanceId: "claude-named-personal", driverKind: "claudeAgent", billing: "subscription" },
      { instanceId: "claude-gmail", driverKind: "claudeAgent", billing: "subscription" },
      { instanceId: "grok", driverKind: "grokAgent" },
      { instanceId: "openai", driverKind: "openai-compat", billing: "payPerUse" },
      { instanceId: "computer", driverKind: "boxAgent", billing: "subscription" },
    ], owner);
    expect(counts).toEqual({ personal: 2, subscriptions: 2, total: 3 });
    // Before: only owner === "personal" counted, so all-Company subscriptions read "None yet".
    expect(privateBotAccounts([{ instanceId: "claude", driverKind: "claudeAgent", billing: "subscription" }], () => "company").total).toBe(1);
    expect(privateBotAccounts([], owner)).toEqual({ personal: 0, subscriptions: 0, total: 0 });
  });

  // The server's ladder walk, failover and stand-ins all read one refusal
  // (engineTierRefusal); this is that refusal applied to the shared walk.
  const claudeCompany = candidate("claude", "claudeAgent");
  const chatgptPersonal = candidate("chatgpt-personal", "codex");
  const owners: Record<string, "company" | "personal"> = { claude: "company", "chatgpt-personal": "personal" };
  const refuseFor = (bot: { personal?: boolean }): LadderContext["refuse"] => (engine) =>
    (bot.personal ? owners[engine.instanceId] === "personal" : ownerAllows(bot, { owner: owners[engine.instanceId]! }, false)) ? undefined : "owner";
  const ladder = [{ engine: "claudeAgent" }, { engine: "codex" }];

  it("with company Claude and personal ChatGPT, the Private Bot walks onto ChatGPT and a company bot onto Claude", () => {
    const stored = { instanceId: "claude", model: "claude-model" };
    const personal = resolveLadder(ladder, stored, { candidates: [claudeCompany, chatgptPersonal], needsDelegation: false, refuse: refuseFor(personalBot) });
    expect(personal.choice?.selection.instanceId).toBe("chatgpt-personal");
    expect(personal.skipped).toContainEqual(expect.objectContaining({ instanceId: "claude", reason: "owner" }));
    const company = resolveLadder(ladder, stored, { candidates: [claudeCompany, chatgptPersonal], needsDelegation: false, refuse: refuseFor(companyBot) });
    expect(company.choice?.selection.instanceId).toBe("claude");
  });

  it("the personal-only first pass leaves company fallback to the next pass", () => {
    const resolution = resolveLadder(ladder, { instanceId: "chatgpt-personal", model: "chatgpt-personal-model" }, {
      candidates: [claudeCompany, chatgptPersonal], needsDelegation: false, refuse: refuseFor(personalBot),
      resting: (engine) => engine.instanceId === "chatgpt-personal",
    });
    expect(resolution.choice).toBeUndefined();
  });

  it("a company bot fails over onto personal ChatGPT: the tag does not wall it off", () => {
    const resolution = resolveFailover({
      ladder, failed: { instanceId: "claude", model: "claude-model" }, tried: new Set(["claude"]), modelClass: "Mezcal", mayDrop: true,
      context: { candidates: [claudeCompany, chatgptPersonal], needsDelegation: false, refuse: refuseFor(companyBot) },
      classOf: () => "Mezcal",
    });
    expect(resolution.choice?.selection.instanceId).toBe("chatgpt-personal");
  });

  it("the stop line names when a personal subscription is back, and never mentions company AI", () => {
    const at = new Date(2026, 9, 1, 15, 0).getTime();
    expect(personalStopLine({ until: at }, () => "3:00 PM")).toBe("Your personal subscriptions are resting until 3:00 PM, so this turn stopped.");
    expect(personalStopLine({ until: at, keyWaiting: true }, () => "3:00 PM")).toMatch(/choose Keep going\.$/);
    expect(personalStopLine({ noAccounts: true }, () => "")).toMatch(/^No available AI model/);
    expect(personalStopLine({ companyKeyWaiting: true }, () => "")).toMatch(/choose Use company key/);
    expect(personalStopLine({ companyKeyWaiting: true, keysPausedUntil: at }, () => "3:00 PM")).toBe("Pay-per-use is off until 3:00 PM, so this turn stopped.");
  });
});

describe("rule 4: connections", () => {
  it("the Private Bot gets only personal connections; company bots never get them", () => {
    expect(connectionsFor({ personal: true }, ["mochii", "nexus", "my-notes"], ["my-notes"])).toEqual(["my-notes"]);
    expect(connectionsFor({}, ["mochii", "nexus", "my-notes"], ["my-notes"])).toEqual(["mochii", "nexus"]);
  });
});

describe("rule 5: no delegation either way", () => {
  const chibi: RosterMember = { id: "chibi", name: "Chibi", chiefOfStaff: true };
  const writer: RosterMember = { id: "writer", name: "Writer" };
  const mine: RosterMember = { id: "mine", name: "Sunny", personal: true };
  const team = [chibi, writer, mine];

  it("Chibi and company bots can't reach the Private Bot, and it can't reach them", () => {
    expect(sameSideOfPersonalLine(chibi, mine)).toBe(false);
    expect(canReachPeer(chibi, mine)).toBe(false);
    expect(canReachPeer(writer, mine)).toBe(false);
    expect(canReachPeer(mine, chibi)).toBe(false);
    expect(canReachPeer(mine, writer)).toBe(false);
    expect(canReachPeer(chibi, writer)).toBe(true);
  });

  it("it is not on Chibi's roster, and its name does not resolve for a company bot", () => {
    expect(reachablePeers(team, chibi).map((bot) => bot.id)).toEqual(["writer"]);
    expect(reachablePeers(team, mine)).toEqual([]);
    expect(resolveTeammate(team, chibi, "Sunny")).toHaveProperty("error");
  });
});

describe("rule 5's one exception: the Private Bot and Chibi link (Erick, 2026-10-09)", () => {
  // As the store keeps them: Chibi leads its own team with an allow-list;
  // the Private Bot is in no team and has no peers.
  const chibi: RosterMember = { id: "chibi", name: "Chibi", builtin: "chibi", chiefOfStaff: true, section: "General", peers: ["writer"] };
  const writer: RosterMember = { id: "writer", name: "Writer", section: "General" };
  const otherChief: RosterMember = { id: "ops-chief", name: "Ops chief", chiefOfStaff: true, section: "Ops" };
  const mine: RosterMember = { id: "mine", name: "Sunny", personal: true, peers: [] };
  const subscription = { id: "claude-personal", name: "Claude (Personal)", personal: true as const, subscription: { instanceId: "claude", provider: "claude" } };
  const team = [chibi, writer, otherChief, mine];
  let on = true;
  setPrivateChibiLinkReader(() => on);
  afterEach(() => { on = true; });

  it("lets the Private Bot and Chibi reach each other while the link is on", () => {
    expect(privateChibiLinked(chibi, mine)).toBe(true);
    expect(privateChibiLinked(mine, chibi)).toBe(true);
    expect(canContactTeamOf(chibi, mine)).toBe(true);
    expect(canContactTeamOf(mine, chibi)).toBe(true);
    expect(peerAllowed(chibi, mine)).toBe(true);
    expect(peerAllowed(mine, chibi)).toBe(true);
    expect(canReachPeer(chibi, mine)).toBe(true);
    expect(canReachPeer(mine, chibi)).toBe(true);
  });

  it("keeps every other company bot walled off from the Private Bot, both ways, with the link on", () => {
    for (const company of [writer, otherChief, { ...chibi, id: "not-builtin", builtin: undefined }]) {
      expect(canReachPeer(company, mine)).toBe(false);
      expect(canReachPeer(mine, company)).toBe(false);
      expect(peerAllowed(company, mine)).toBe(false);
      expect(canContactTeamOf(mine, company)).toBe(false);
    }
    // A subscription bot of a personal account is not the Private Bot.
    expect(privateChibiLinked(chibi, subscription)).toBe(false);
    expect(canReachPeer(chibi, subscription)).toBe(false);
    // And the link never widens Chibi's reach into other teams.
    expect(canReachPeer(chibi, otherChief)).toBe(false);
  });

  it("is a full wall again when the link is off (the person's switch or MDM)", () => {
    on = false;
    expect(privateChibiLinked(chibi, mine)).toBe(false);
    expect(canReachPeer(chibi, mine)).toBe(false);
    expect(canReachPeer(mine, chibi)).toBe(false);
    expect(reachablePeers(team, mine)).toEqual([]);
    expect(reachablePeers(team, chibi).map((bot) => bot.id)).toEqual(["writer"]);
    expect(resolveTeammate(team, mine, "Chibi")).toHaveProperty("error");
  });

  it("lists exactly the other one: Chibi for the Private Bot, and the Private Bot added to Chibi's reach", () => {
    expect(reachablePeers(team, mine).map((bot) => bot.id)).toEqual(["chibi"]);
    expect(reachablePeers(team, chibi).map((bot) => bot.id)).toEqual(["writer", "mine"]);
    expect(reachablePeers(team, writer).map((bot) => bot.id)).not.toContain("mine");
    expect(resolveTeammate(team, mine, "Chibi")).toEqual({ id: "chibi", byName: true });
    expect(resolveTeammate(team, chibi, "Sunny")).toEqual({ id: "mine", byName: true });
    expect(resolveTeammate(team, writer, "Sunny")).toHaveProperty("error");
  });

  it("orchestrates through Chibi only: a hand-edited peers list or another Chief never widens it (Erick, 2026-10-24)", () => {
    const widened: RosterMember = { ...mine, peers: ["writer", "ops-chief", "claude-personal"] };
    for (const target of [writer, otherChief, subscription as RosterMember]) {
      expect(canReachPeer(widened, target)).toBe(false);
      expect(canContactTeamOf(widened, target)).toBe(false);
    }
    expect(reachablePeers([...team, subscription as RosterMember], widened).map((bot) => bot.id)).toEqual(["chibi"]);
    expect(resolveTeammate(team, widened, "Writer")).toHaveProperty("error");
    expect(PRIVATE_BOT_LINK_PROMPT).toContain("You orchestrate through Chibi");
    expect(PRIVATE_BOT_LINK_PROMPT).toContain("You never create bots, teams or rooms");
    expect(PRIVATE_BOT_PROMPT).toContain("You never create bots, teams or rooms");
  });

  it("never puts the Private Bot on Chibi's team roster; Chibi's own line names it instead", () => {
    const prompt = chiefOfStaffSystemPrompt("chibi", team, true, "", false, true, true);
    expect(prompt).toContain("[id: writer]");
    expect(prompt).not.toContain("[id: mine]");
    expect(prompt).not.toContain("Sunny");
    const line = chibiPrivateBotLinkPrompt({ id: "mine", name: "Sunny" });
    expect(line).toContain("Sunny [id: mine]");
    expect(line).toContain("private memory are not yours to search");
    expect(line).not.toMatch(/\u2014/);
  });

  it("tells the Private Bot about Chibi only while the link is on, and keeps today's text when it is off", () => {
    expect(privateBotPrompt(false)).toBe(PRIVATE_BOT_PROMPT);
    expect(PRIVATE_BOT_PROMPT).toContain("you cannot contact Chibi");
    expect(PRIVATE_BOT_PROMPT).toContain("Share with Chibi");
    expect(privateBotPrompt(true)).toBe(PRIVATE_BOT_LINK_PROMPT);
    expect(PRIVATE_BOT_LINK_PROMPT).toContain("You can talk with Chibi");
    expect(PRIVATE_BOT_LINK_PROMPT).toContain("with no other bot");
    expect(PRIVATE_BOT_LINK_PROMPT).toContain("You decide what to tell it");
    expect(PRIVATE_BOT_LINK_PROMPT).toContain("Your memories stay private");
    expect(PRIVATE_BOT_LINK_PROMPT).not.toContain("you cannot contact Chibi");
    for (const text of [PRIVATE_BOT_PROMPT, PRIVATE_BOT_LINK_PROMPT]) expect(text).not.toMatch(/\u2014/);
  });

  it("audits ids and counts only, with the direction", () => {
    expect(privateChibiLinkAudit(chibi, mine, "ask_bot", "chibi-thread", "What is on my list today?", "mine-thread")).toEqual({
      direction: "chibi-to-private", tool: "ask_bot", fromBotId: "chibi", toBotId: "mine", sourceThreadId: "chibi-thread",
      targetThreadId: "mine-thread", characters: 25,
    });
    const back = privateChibiLinkAudit(mine, chibi, "delegate_bot", "mine-thread", "Book the room");
    expect(back).toMatchObject({ direction: "private-to-chibi", characters: 13 });
    expect(JSON.stringify(back)).not.toContain("Book the room");
  });
});

describe("rule 7: the Private Bot never spawns bots (Erick, 2026-10-24)", () => {
  it("refuses every bot, team and room setup endpoint to any personal bot", () => {
    for (const path of PRIVATE_BOT_DENIED_INTERNAL_PATHS) {
      expect(privateBotInternalRefusal({ personal: true }, path)).toBe(PERSONAL_BOT_REFUSALS.noSpawn);
      const subscriptionBot = { personal: true, subscription: { provider: "claude" } };
      expect(privateBotInternalRefusal(subscriptionBot, path)).toBe(PERSONAL_BOT_REFUSALS.noSpawn);
      // Company bots keep their own checks (only a Chief creates bots).
      expect(privateBotInternalRefusal({}, path)).toBeUndefined();
    }
    expect([...PRIVATE_BOT_DENIED_INTERNAL_PATHS]).toEqual(expect.arrayContaining([
      "/api/internal/create-bot", "/api/internal/bot-interview", "/api/internal/team-setup-requests", "/api/internal/create-room",
    ]));
  });

  it("leaves its Chibi link, its own threads and its memory alone", () => {
    for (const path of ["/api/internal/ask-bot", "/api/internal/delegate-bot", "/api/internal/coordinate-bots", "/api/internal/threads", "/api/internal/nexus/recall", "/api/internal/agents"]) {
      expect(privateBotInternalRefusal({ personal: true }, path)).toBeUndefined();
    }
    expect(PERSONAL_BOT_REFUSALS.noSpawn).toContain("Ask Chibi");
    expect(PERSONAL_BOT_REFUSALS.noSpawn).not.toMatch(/\u2014/);
  });
});

describe("the roster invariants", () => {
  const roster = (bot: Record<string, unknown>) => [{ id: "chibi", name: "Chibi", builtin: "chibi", chiefOfStaff: true }, { id: "mine", name: "Sunny", personal: true, ...bot }];

  it("accepts a plain Private Bot", () => {
    expect(personalBotViolation(roster({}))).toBeUndefined();
  });

  it("refuses a second one, the Chief role, the name Chibi, a team and peers", () => {
    expect(personalBotViolation([...roster({}), { id: "two", name: "Two", personal: true }])).toBe(PERSONAL_BOT_REFUSALS.exists);
    expect(personalBotViolation(roster({ chiefOfStaff: true }))).toBe(PERSONAL_BOT_REFUSALS.role);
    expect(personalBotViolation(roster({ name: " chibi " }))).toBe(PERSONAL_BOT_REFUSALS.name);
    expect(personalBotViolation(roster({ section: "Sales" }))).toBe(PERSONAL_BOT_REFUSALS.team);
    expect(personalBotViolation(roster({ peers: ["chibi"] }))).toBe(PERSONAL_BOT_REFUSALS.delegation);
    expect(personalBotViolation([{ id: "w", name: "W", peers: ["mine"] }, ...roster({})])).toBe(PERSONAL_BOT_REFUSALS.delegation);
  });

  it("refuses a PATCH that would break a rule, before any work", () => {
    const context = { personalBotId: "mine", personalConnections: { mcpServers: ["my-notes"], accounts: ["acct-me"] } };
    const mine = { id: "mine", personal: true };
    expect(personalBotPatchRefusal(mine, { name: "Chibi" }, context)).toBe(PERSONAL_BOT_REFUSALS.name);
    expect(personalBotPatchRefusal(mine, { chiefOfStaff: true }, context)).toBe(PERSONAL_BOT_REFUSALS.role);
    expect(personalBotPatchRefusal(mine, { section: "Ops" }, context)).toBe(PERSONAL_BOT_REFUSALS.team);
    expect(personalBotPatchRefusal(mine, { mcpServers: ["mochii"] }, context)).toBe(PERSONAL_BOT_REFUSALS.companyConnection);
    expect(personalBotPatchRefusal(mine, { accounts: ["acct-company"] }, context)).toBe(PERSONAL_BOT_REFUSALS.companyConnection);
    expect(personalBotPatchRefusal(mine, { mcpServers: ["my-notes"], accounts: ["acct-me"], name: "Sunny" }, context)).toBeUndefined();
    const company = { id: "writer" };
    expect(personalBotPatchRefusal(company, { peers: ["mine"] }, context)).toBe(PERSONAL_BOT_REFUSALS.delegation);
    expect(personalBotPatchRefusal(company, { mcpServers: ["my-notes"] }, context)).toBe(PERSONAL_BOT_REFUSALS.personalConnection);
    expect(personalBotPatchRefusal(company, { accounts: ["acct-me"] }, context)).toBe(PERSONAL_BOT_REFUSALS.personalConnection);
    // no request makes any bot the Private Bot
    expect(personalBotPatchRefusal(company, { personal: true }, context)).toBe(PERSONAL_BOT_REFUSALS.notCreatedHere);
    expect(personalBotPatchRefusal(null, { personal: true }, context)).toBe(PERSONAL_BOT_REFUSALS.notCreatedHere);
  });

  it("never lets it be named Chibi, in any case", () => {
    for (const name of ["Chibi", "chibi", " CHIBI "]) expect(personalBotNameError(name)).toBe(PERSONAL_BOT_REFUSALS.name);
    expect(personalBotNameError("Chibi Jr")).toBeUndefined();
  });
});

describe("creating it", () => {
  it("takes a name, a persona and an icon, and refuses Chibi and unknown fields", () => {
    expect(parseCreate({ name: " Sunny ", soul: "Help me plan my week.", color: "coral", mascotBody: "cursor" }))
      .toEqual({ ok: true, input: { name: "Sunny", soul: "Help me plan my week.", color: "coral", mascotBody: "cursor" } });
    expect(parseCreate({ name: "Chibi" })).toEqual({ ok: false, error: PERSONAL_BOT_REFUSALS.name });
    expect(parseCreate({ name: "" })).toMatchObject({ ok: false });
    expect(parseCreate({ name: "Sunny", chiefOfStaff: true })).toEqual({ ok: false, error: "unsupported field: chiefOfStaff" });
    expect(parseCreate({ name: "Sunny", color: "plaid" })).toMatchObject({ ok: false });
  });
});

describe("rule 6: MDM", () => {
  it("is allowed without a profile, disabled only by PersonalBot: disabled, and an unreadable profile is unmanaged", async () => {
    const unmanaged = new PersonalBotMdm(async () => parseManagedPreferences({}));
    await unmanaged.refresh();
    expect([unmanaged.allowed(), unmanaged.managed()]).toEqual([true, false]);
    const disabled = new PersonalBotMdm(async () => parseManagedPreferences({ PersonalBot: "disabled" }));
    await disabled.refresh();
    expect([disabled.allowed(), disabled.managed(), disabled.policy()]).toEqual([false, true, "disabled"]);
    const broken = new PersonalBotMdm(async () => { throw new Error("plutil"); });
    await broken.refresh();
    expect(broken.allowed()).toBe(true);
  });

  it("allows the Chibi link without a profile, and PrivateBotChibiLink: disabled turns it off on its own", async () => {
    const unmanaged = new PersonalBotMdm(async () => parseManagedPreferences({}));
    await unmanaged.refresh();
    expect([unmanaged.chibiLinkAllowed(), unmanaged.chibiLinkManaged()]).toEqual([true, false]);
    const apart = new PersonalBotMdm(async () => parseManagedPreferences({ PrivateBotChibiLink: "disabled" }));
    await apart.refresh();
    expect([apart.allowed(), apart.chibiLinkAllowed(), apart.chibiLinkManaged()]).toEqual([true, false, true]);
    const allowed = new PersonalBotMdm(async () => parseManagedPreferences({ PrivateBotChibiLink: "allowed" }));
    await allowed.refresh();
    expect([allowed.chibiLinkAllowed(), allowed.chibiLinkManaged()]).toEqual([true, true]);
  });
});

describe("the usage ledger", () => {
  const row = (owner?: "personal"): UsageRow => ({ at: "2026-10-01T00:00:00.000Z", botId: "b", botName: "B", threadId: "t", instanceId: "i", driverKind: "codex",
    model: "m", input: 1, output: 1, costUsd: 0, trigger: { kind: "owner" }, ...(owner ? { owner } : {}) });

  it("company reports leave the Private Bot's rows out", () => {
    const rows = [row(), row("personal")];
    expect(usageForOwner(rows, "company")).toEqual([row()]);
    expect(usageForOwner(rows, "personal")).toEqual([row("personal")]);
    expect(usageForOwner(rows, "all")).toHaveLength(2);
    expect([isUsageOwnerFilter("company"), isUsageOwnerFilter("boss")]).toEqual([true, false]);
  });
});

// These fixtures exercise opted-in collaboration and its existing access boundaries.
beforeEach(() => setCollaborationReader(() => true));
afterEach(() => setCollaborationReader(() => false));
