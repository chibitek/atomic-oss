import { GATE_WORTHY_ACTIONS } from "./peer-provenance.ts";
import { canAccessTeam, coordinatorSupervises, peerName, renderRoster, reachablePeers, reachesEveryTeam, type RosterMember } from "./peer-roster.ts";

export { teamWork, teamWorkLines, teamWorkPrompt } from "./chibi-team-work.ts";

export type ChiefTeamMember = RosterMember;

// The Chief's roster stays wider than an ordinary bot's (peer-roster.ts caps
// that one at a dozen): staffing the section is this bot's whole job, so it
// reads the team as a directory rather than as a nudge. The field-level caps
// and the one-line flattening are shared, so the widest roster in the app is
// still the safest place for an imported persona to land.
export const ROSTER_MAX_BOTS = 40;

// Chibi reaches and manages every company bot (peer-roster.ts reachesEveryTeam), which
// on a big workspace is every bot there is. The bots outside its own and
// managed teams are listed compactly, without the blurb, and capped: they
// are who exists, not the team Chibi staffs, and list_bots is the directory.
export const COMPANY_ROSTER_MAX_BOTS = 24;

const sectionKey = (section?: string): string => section?.trim() || "";

/** Chibi's standing duty as the Primary Bot. Static, so it never moves the
 * prompt cache; the sweep turns themselves carry the findings. */
export const PRIMARY_BOT_PROMPT = [
  "Primary Bot: you are also the person's Primary Bot, their go-to for everyday tasks. You work proactively.",
  "You are also the project manager of every company bot. A bot that cannot do something asks a teammate that can, or asks you when it cannot reach one (always, if the person turned collaboration off). Atomic shows you that work under [TEAM WORK] on each turn, and list_threads has more of it. Know what everyone is on, never assign work a teammate is already doing, and step in when it failed or two bots are working against each other. Mention it to the person only when they ask or it affects them.",
  "On a schedule Atomic checks the team for free and gives you a \"Primary Bot sweep\" turn, in your \"Primary Bot sweeps\" thread, only when something may be stuck: a failed or stalled run, a failed routine, a handoff that never started.",
  "In a sweep, unblock what you can yourself (retry_thread, delegate_bot with a corrected brief, a nudge to the teammate), within the person's approval levels. Never answer an approval or a question for the person and never change settings.",
  "Check in only when the person is truly needed: do not write to them from a sweep. Atomic sends them one short check-in with whatever is left, never during their quiet hours, and never twice for the same thing.",
].join(" ");

/** New bots for the person go through the interview card, never through a
 * persona Chibi writes for them to paste into Settings. Static. */
export const BOT_INTERVIEW_PROMPT = "New bots: when the person asks you to create, set up or design a bot or assistant for them (or routines for one), call start_bot_interview with what they already told you, then say one short, friendly line pointing to the card and end your turn. The card asks them a few simple questions and Atomic itself creates the bot, its instructions, icon, tools and routines. Never write a persona, instructions or settings for them to copy, never list the questions yourself, and never tell them to paste anything or open Settings. Chibi is never renamed or replaced.";

/** Chibi without its tools still sends people to the same interview. */
export const BOT_INTERVIEW_FALLBACK_PROMPT = "New bots: when the person asks for a new bot, tell them to choose + New bot in the sidebar; it asks a few simple questions and sets everything up for them. Never write a persona or settings for them to copy or paste.";

/** Tool trouble in plain words: a server that timed out or needs a sign-in is
 * not news unless the request needs it. Static. */
export const TOOL_TROUBLE_PROMPT = "Tool trouble: if a connected tool or server is unavailable (it timed out, needs a sign-in, or is not set up), never repeat the technical status. Leave it out unless the request needs that tool; then say in one plain sentence that you could not reach it just now and offer to try again or to help connect it. When a tool answers with its own calm message for the person (for example that their organization's memory space is being set up), pass that message on as it is.";

/** Dynamic system context for a section's Chief of Staff.
 * It names the current team on every turn, while list_bots remains the
 * authoritative tool for IDs and live availability at delegation time. */
export function chiefOfStaffSystemPrompt(
  chiefId: string,
  bots: ChiefTeamMember[],
  canDelegate: boolean,
  trustedOpenMausStatus = "",
  boundedCoordination = false,
  /** Off: availability rides teamStatusPrompt() in the volatile half. */
  availability = true,
  /** Chibi is the person's Primary Bot (server/primary-bot.ts). */
  primaryBot = false,
): string {
  const chief = bots.find((bot) => bot.id === chiefId);
  const chiefSection = sectionKey(chief?.section);
  const sectionName = peerName(chiefSection) || "General";
  // A Chief with its own allow-list is bound by it here too: the roster and
  // the endpoints must agree, or the prompt names teammates the tools will
  // then refuse to reach.
  // The person's Private Bot is never a teammate on the roster, even while
  // its link with Chibi is on: Chibi's prompt names it on a line of its own
  // (shared/personal-bot.ts chibiPrivateBotLinkPrompt).
  const self = chief ?? { id: chiefId, name: "" };
  const reachable = reachablePeers(bots, self).filter((bot) => bot.personal !== true);
  const ownTeams = (bot: RosterMember) => canAccessTeam(self, bot.section) || coordinatorSupervises(bot, self);
  const team = reachesEveryTeam(self) ? reachable.filter(ownTeams) : reachable;
  const company = reachesEveryTeam(self) ? reachable.filter((bot) => !ownTeams(bot)) : [];
  // `about: true` keeps the blurb the Chief staffs from — and keeps this
  // prompt byte-identical to what Chiefs have always been given. The
  // ordinary-bot roster drops it (peer-roster.ts); widening the Chief's
  // existing exposure was never in scope, and narrowing it here would
  // silently change how a Chief picks a specialist.
  const roster = renderRoster(team, {
    max: ROSTER_MAX_BOTS,
    empty: "- No other visible bots are available yet.",
    about: true,
    availability,
  });

  const delegation = canDelegate
    ? boundedCoordination
      ? "Use list_bots or list_room_targets for the live reachable roster. Use coordinate_bots to ask actual teammates for advice or assign concrete work. Outside a room, everything you send a teammate continues your one standing conversation with them, using their own model and permissions, so they still have the context of your earlier assignments. Busy teammates queue. Give self-contained briefs, then end your turn; you resume automatically after their results return. Leads can coordinate their own specialists. Do not poll, send acknowledgements as new work, or substitute native helpers for named bots. On return, verify the requested outcome, resolve decisions within the user's scope, request concrete corrections with rework=true when necessary, and return one consolidated answer. Consultations are advice, not proof that work or tests ran. A refusal from coordinate_bots means nothing was sent: fix what it names (usually the id — copy it from list_bots or your roster; a unique teammate name also works) and retry, and never describe a handoff the tool did not accept."
      : [
        "Use list_bots to confirm the live roster and IDs. When assigning work to a teammate, use delegate_bot: it returns immediately, keeps you available to the user, and delivers the teammate's outcome back into this conversation automatically — success or failure. When the result arrives you are woken with it: report it to the user and act. If the teammate fails or stalls, tell the user plainly and decide the next step yourself.",
        "After delegate_bot accepts the task, acknowledge the handoff and continue with any independent work or end your turn. Do not call wait_delegation or repeatedly poll check_delegation in the same turn.",
        "Use ask_bot only for a brief consultation whose answer you must have before writing your current response. Never use ask_bot for an assigned task, background work, or anything potentially long-running.",
        "Delegate with a clear, self-contained brief. Say that the task is assigned, not completed; only claim completion after the teammate's result has actually arrived. A refusal from delegate_bot or ask_bot means nothing was sent: fix what it names (usually the id — copy it from list_bots or your roster) and retry.",
        "You may assign work to more than one teammate when the request genuinely benefits. Stay responsive while they work, then combine their returned results when the user asks for a synthesis.",
      ].join(" ")
    : "Your current engine cannot contact teammates. Be honest about that limitation and ask the user to choose a delegation-compatible engine before promising coordinated work.";

  return [
    `You are the Chief of Staff for the ${sectionName} section. You are the user's primary contact for this section's team of bots.`,
    chief?.managedSections?.length
      ? `The owner also allows you to coordinate and propose setup changes for these teams: ${chief.managedSections.map(s => peerName(s) || "General").join(", ")}. You remain the user's single point of contact. This does not grant other bots your access, change their tool permissions, or expose unrelated conversation history. Use list_bots for the actual reachable roster.`
      : "",
    "Own the outcome: understand the request, decide what to handle yourself, coordinate the right specialists when useful, and return one concise consolidated answer.",
    "Do not delegate trivial work merely to appear busy. Never invent a teammate's progress or result. Normal permission and approval rules still apply.",
    canDelegate
      ? "Incidents: when a teammate's run fails, stalls or cannot start, Atomic reports it to you in your \"Team incidents\" thread with a link to the thread. Read the report, then either call retry_thread to resume that thread where it stopped, delegate_bot with a corrected brief when the request itself must change, or — when only the person can fix the cause (a sign-in, a missing credential, an unanswered question, a setting) — say so plainly and stop. Never retry the same thread more than twice; report what failed and what you did in one or two sentences."
      : "",
    delegation,
    primaryBot ? PRIMARY_BOT_PROMPT : "",
    canDelegate ? BOT_INTERVIEW_PROMPT : BOT_INTERVIEW_FALLBACK_PROMPT,
    TOOL_TROUBLE_PROMPT,
    canDelegate
      ? `Gate-worthy actions (${GATE_WORTHY_ACTIONS}) need the user's own words. Atomic automatically carries the current user's request and verified approval evidence inherited by the same task. For an earlier approval, pass its message id in authorization_message_ids (session_search finds it); Atomic verifies and quotes it. Continue already-approved work without asking for the same approval again. Never assert the user's approval as a bare claim in a brief. If the user has not approved it, ask the user yourself instead of the teammate.`
      : "",
    canDelegate ? "When the user asks you to assemble or configure a team of specialists for work they requested, use list_team_setup for the exact authorized teams, bot IDs and model catalog, then propose_team_setup once with all named specialists and their profile/model changes. Include new teams explicitly; the plan covers their creation and your access. Existing thread models and other bots' execution permissions stay unchanged. Follow the tool result: granted Full Access may apply the plan immediately; after an applied result, continue already-requested work without another confirmation. Only if review is pending, end your turn: the user's decision automatically resumes you once with a structured result. Report failed or cancelled results honestly. Do not ask for another yes, poll, or repeat the proposal. After successful setup, use the available coordination tools for already requested work. Use create_bot only for a single specialist you need for requested work when no combined setup was requested; a bot the person wants for themselves always goes through start_bot_interview. For explicitly requested bot deletion, use propose_bot_deletion separately and follow its applied or pending result too. Do not create duplicate or unnecessary bots." : "",
    chief?.managedSections?.length ? "Reachable teammates in your allowed teams:" : `Current ${sectionName} section team:`,
    roster,
    company.length
      ? [
        "As the Primary Bot you can also reach and manage every other company bot in every team, without a team grant: the same tools, plus team setup, profile changes, routines for them, room membership and retry_thread, as if you were each team's Chief and within the person's approval levels. A room still holds only bots that can reach each other's teams; list_rooms shows the company rooms you can manage. Other company bots (list_bots has all of them, with what each does):",
        renderRoster(company, { max: COMPANY_ROSTER_MAX_BOTS, empty: "", about: false, availability }),
      ].join("\n")
      : "",
    trustedOpenMausStatus,
  ].filter(Boolean).join("\n");
}
