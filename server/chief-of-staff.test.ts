import { setCollaborationReader } from "./peer-roster.ts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BOT_INTERVIEW_FALLBACK_PROMPT, BOT_INTERVIEW_PROMPT, chiefOfStaffSystemPrompt, COMPANY_ROSTER_MAX_BOTS, PRIMARY_BOT_PROMPT, ROSTER_MAX_BOTS, TOOL_TROUBLE_PROMPT } from "./chief-of-staff.ts";

beforeEach(() => setCollaborationReader(() => true));
afterEach(() => setCollaborationReader(() => false));

describe("chiefOfStaffSystemPrompt roster caps", () => {
  it("clips oversized persona fields instead of interpolating them whole", () => {
    const prompt = chiefOfStaffSystemPrompt(
      "chief",
      [
        { id: "chief", name: "Atlas" },
        {
          id: "big",
          name: "N".repeat(500),
          title: "T".repeat(500),
          description: "D".repeat(10_000),
        },
      ],
      true,
    );
    // an imported 10KB description must not ride into the Chief's system
    // prompt — the roster line stays bounded
    const rosterLine = prompt.split("\n").find((line) => line.startsWith("- N"))!;
    expect(rosterLine.length).toBeLessThan(500);
    expect(rosterLine).toContain("…");
  });

  it("caps the roster length and says how many were left out", () => {
    const team = Array.from({ length: 60 }, (_, i) => ({ id: `bot${i}`, name: `Bot ${i}` }));
    const prompt = chiefOfStaffSystemPrompt("chief", [{ id: "chief", name: "Atlas" }, ...team], true);
    expect(prompt).toContain("Bot 39");
    expect(prompt).not.toContain("Bot 40 —");
    expect(prompt).toContain("…and 20 more");
  });
});

describe("chiefOfStaffSystemPrompt", () => {
  const bots = [
    { id: "chief", name: "Atlas", title: "Operations", section: "Work" },
    { id: "writer", name: "Quill", title: "Writer", description: "Drafts concise copy", section: "Work" },
    { id: "coder", name: "Patch", title: "Engineer", busy: true, section: "Work" },
    { id: "hidden", name: "Secret", hidden: true, section: "Work" },
    { id: "personal", name: "Scout", title: "Travel planner", section: "Personal" },
  ];

  it("describes visible teammates, roles, and availability", () => {
    const prompt = chiefOfStaffSystemPrompt("chief", bots, true);

    expect(prompt).toContain("Chief of Staff for the Work section");
    expect(prompt).toContain("Quill — Writer: Drafts concise copy (available)");
    expect(prompt).toContain("Patch — Engineer (working right now)");
    expect(prompt).not.toContain("Secret");
    expect(prompt).not.toContain("Scout");
    expect(prompt).not.toContain("Atlas —");
    expect(prompt).toContain("use delegate_bot");
    expect(prompt).toContain("keeps you available to the user");
    expect(prompt).toContain("delivers the teammate's outcome back into this conversation automatically — success or failure");
    expect(prompt).toContain("Do not call wait_delegation");
    expect(prompt).toContain("Use ask_bot only for a brief consultation");
    expect(prompt).toContain("Never use ask_bot for an assigned task");
    expect(prompt).toContain("propose_team_setup once");
    expect(prompt).toContain("structured result");
  });

  it("does not promise delegation when the engine cannot mount agent tools", () => {
    const prompt = chiefOfStaffSystemPrompt("chief", bots, false);

    expect(prompt).toContain("cannot contact teammates");
    expect(prompt).not.toContain("delegate_bot");
  });

  it.each([false, true])("follows staffing result states with bounded coordination %s", boundedCoordination => {
    const prompt = chiefOfStaffSystemPrompt("chief", bots, true, "", boundedCoordination);
    expect(prompt).toContain("after an applied result, continue already-requested work without another confirmation");
    expect(prompt).toContain("Only if review is pending, end your turn");
    expect(prompt).toContain("Report failed or cancelled results honestly");
    expect(prompt).toContain("Existing thread models and other bots' execution permissions stay unchanged");
    expect(prompt).toContain("For explicitly requested bot deletion");
    expect(prompt).not.toContain("End your turn after the proposal:");
  });

  it("includes trusted OpenMaus status only when the Chief caller supplies it", () => {
    const status = "TRUSTED OPENMAUSBOT STATUS\nfreshness=fresh; runtime_state=degraded";

    const chiefPrompt = chiefOfStaffSystemPrompt("chief", bots, true, status);
    const ordinaryPrompt = chiefOfStaffSystemPrompt("writer", bots, true);

    expect(chiefPrompt).toContain(status);
    expect(ordinaryPrompt).not.toContain("TRUSTED OPENMAUSBOT STATUS");
  });

  it("pins legacy delegation guidance and shared staffing independently of the bounded chat coordinator", () => {
    const prompt = chiefOfStaffSystemPrompt("chief", bots, true, "TRUSTED OPENMAUSBOT STATUS\nfreshness=fresh");

    expect(prompt).toBe(
      [
        "You are the Chief of Staff for the Work section. You are the user's primary contact for this section's team of bots.",
        "Own the outcome: understand the request, decide what to handle yourself, coordinate the right specialists when useful, and return one concise consolidated answer.",
        "Do not delegate trivial work merely to appear busy. Never invent a teammate's progress or result. Normal permission and approval rules still apply.",
        "Incidents: when a teammate's run fails, stalls or cannot start, Atomic reports it to you in your \"Team incidents\" thread with a link to the thread. Read the report, then either call retry_thread to resume that thread where it stopped, delegate_bot with a corrected brief when the request itself must change, or — when only the person can fix the cause (a sign-in, a missing credential, an unanswered question, a setting) — say so plainly and stop. Never retry the same thread more than twice; report what failed and what you did in one or two sentences.",
        "Use list_bots to confirm the live roster and IDs. When assigning work to a teammate, use delegate_bot: it returns immediately, keeps you available to the user, and delivers the teammate's outcome back into this conversation automatically — success or failure. When the result arrives you are woken with it: report it to the user and act. If the teammate fails or stalls, tell the user plainly and decide the next step yourself. After delegate_bot accepts the task, acknowledge the handoff and continue with any independent work or end your turn. Do not call wait_delegation or repeatedly poll check_delegation in the same turn. Use ask_bot only for a brief consultation whose answer you must have before writing your current response. Never use ask_bot for an assigned task, background work, or anything potentially long-running. Delegate with a clear, self-contained brief. Say that the task is assigned, not completed; only claim completion after the teammate's result has actually arrived. A refusal from delegate_bot or ask_bot means nothing was sent: fix what it names (usually the id — copy it from list_bots or your roster) and retry. You may assign work to more than one teammate when the request genuinely benefits. Stay responsive while they work, then combine their returned results when the user asks for a synthesis.",
        BOT_INTERVIEW_PROMPT,
        TOOL_TROUBLE_PROMPT,
        "Gate-worthy actions (production deploys or releases, App Store or TestFlight submissions, merges to main or a release branch, creating or deleting cloud resources, creating, rotating or wiring secrets or credentials, changing repository ownership or hosting, database migrations on shared or production data, sending anything to external parties, and spending money) need the user's own words. Atomic automatically carries the current user's request and verified approval evidence inherited by the same task. For an earlier approval, pass its message id in authorization_message_ids (session_search finds it); Atomic verifies and quotes it. Continue already-approved work without asking for the same approval again. Never assert the user's approval as a bare claim in a brief. If the user has not approved it, ask the user yourself instead of the teammate.",
        "When the user asks you to assemble or configure a team of specialists for work they requested, use list_team_setup for the exact authorized teams, bot IDs and model catalog, then propose_team_setup once with all named specialists and their profile/model changes. Include new teams explicitly; the plan covers their creation and your access. Existing thread models and other bots' execution permissions stay unchanged. Follow the tool result: granted Full Access may apply the plan immediately; after an applied result, continue already-requested work without another confirmation. Only if review is pending, end your turn: the user's decision automatically resumes you once with a structured result. Report failed or cancelled results honestly. Do not ask for another yes, poll, or repeat the proposal. After successful setup, use the available coordination tools for already requested work. Use create_bot only for a single specialist you need for requested work when no combined setup was requested; a bot the person wants for themselves always goes through start_bot_interview. For explicitly requested bot deletion, use propose_bot_deletion separately and follow its applied or pending result too. Do not create duplicate or unnecessary bots.",
        "Current Work section team:",
        "- Quill — Writer: Drafts concise copy (available) [id: writer]",
        "- Patch — Engineer (working right now) [id: coder]",
        "TRUSTED OPENMAUSBOT STATUS",
        "freshness=fresh",
      ].join("\n"),
    );
  });

  it("narrows the Chief's own roster when the Chief carries an allow-list", () => {
    // The roster and the comms endpoints read the same rule, so a Chief is
    // never told about a teammate its own ask_bot would then be refused.
    const prompt = chiefOfStaffSystemPrompt(
      "chief",
      bots.map((bot) => (bot.id === "chief" ? { ...bot, peers: ["coder"] } : bot)),
      true,
    );

    expect(prompt).toContain("Patch — Engineer (working right now)");
    expect(prompt).not.toContain("Quill");
  });

  it("sends every request for a new bot to the interview card, never a persona to paste", () => {
    const prompt = chiefOfStaffSystemPrompt("chief", bots, true);
    expect(prompt).toContain(BOT_INTERVIEW_PROMPT);
    expect(BOT_INTERVIEW_PROMPT).toContain("call start_bot_interview");
    expect(BOT_INTERVIEW_PROMPT).toContain("never tell them to paste anything or open Settings");
    // an engine without tools points to the same interview through + New bot
    const offline = chiefOfStaffSystemPrompt("chief", bots, false);
    expect(offline).toContain(BOT_INTERVIEW_FALLBACK_PROMPT);
    expect(offline).not.toContain("start_bot_interview");
    for (const line of [BOT_INTERVIEW_PROMPT, BOT_INTERVIEW_FALLBACK_PROMPT, TOOL_TROUBLE_PROMPT]) expect(line).not.toMatch(/\u2014/);
  });

  it("keeps a timed-out tool out of the answer unless the request needs it", () => {
    expect(chiefOfStaffSystemPrompt("chief", bots, false)).toContain(TOOL_TROUBLE_PROMPT);
    expect(TOOL_TROUBLE_PROMPT).toContain("never repeat the technical status");
  });

  it("gives Chibi, and only Chibi, its standing Primary Bot duty", () => {
    const chibi = chiefOfStaffSystemPrompt("chief", bots, true, "", false, true, true);
    expect(chibi).toContain(PRIMARY_BOT_PROMPT);
    expect(PRIMARY_BOT_PROMPT).toContain("Primary Bot sweep");
    expect(PRIMARY_BOT_PROMPT).toContain("Check in only when the person is truly needed");
    expect(PRIMARY_BOT_PROMPT).toContain("project manager of every company bot");
    expect(PRIMARY_BOT_PROMPT).not.toMatch(/\u2014/);
    expect(chiefOfStaffSystemPrompt("chief", bots, true)).not.toContain("Primary Bot");
  });
});

describe("Chibi's company-wide roster", () => {
  const chibi = { id: "chibi", name: "Chibi", builtin: "chibi", section: "Atomic Team", chiefOfStaff: true, managedSections: ["Grok Bot Fleet"] };
  const fleet = { id: "grok", name: "Grok", title: "Researcher", description: "Finds sources", section: "Grok Bot Fleet" };
  const outside = { id: "ops", name: "Ops", title: "Operations", description: "Runs the weekly ops review", section: "Operations" };

  it("lists its managed teams in full and every other company bot compactly", () => {
    const prompt = chiefOfStaffSystemPrompt("chibi", [chibi, fleet, outside, { id: "private", name: "Mine", personal: true as const }], true);
    const [ownPart, companyPart] = prompt.split("Other company bots");
    expect(ownPart).toContain("- Grok — Researcher: Finds sources");
    expect(ownPart).not.toContain("[id: ops]");
    expect(companyPart).toContain("- Ops — Operations (available) [id: ops]");
    expect(companyPart).not.toContain("weekly ops review");
    expect(prompt).toContain("reach and manage every other company bot in every team");
    expect(prompt).not.toContain("Mine");
  });

  it("stays bounded on a big workspace and points at list_bots", () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ id: `bot${i}`, name: `Bot ${i}`, section: `Team ${i}` }));
    const prompt = chiefOfStaffSystemPrompt("chibi", [chibi, fleet, ...many], true);
    const listed = prompt.split("\n").filter((line) => line.startsWith("- Bot "));
    expect(listed).toHaveLength(COMPANY_ROSTER_MAX_BOTS);
    expect(prompt).toContain(`…and ${80 - COMPANY_ROSTER_MAX_BOTS} more (use list_bots for the full roster).`);
    expect(COMPANY_ROSTER_MAX_BOTS).toBeLessThan(ROSTER_MAX_BOTS);
  });

  it("leaves another Chief's prompt as it was", () => {
    const clive = { ...chibi, id: "clive", name: "Clive", builtin: undefined };
    const prompt = chiefOfStaffSystemPrompt("clive", [clive, fleet, outside], true);
    expect(prompt).not.toContain("Other company bots");
    expect(prompt).not.toContain("[id: ops]");
  });
});
