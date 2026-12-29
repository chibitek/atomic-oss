// What a bot is told when this turn cannot reach its teammates, so it says
// the real reason instead of guessing at one.
//
// Nov 13, 2026: on Erick's iPhone, Chibi answered a task @Feedback Engineer
// had delegated to it with "My current engine cannot dispatch direct
// coordination calls to other bots". The engine was fine. A delegated turn
// runs at the comms-depth cap (server/index.ts MAX_COMMS_DEPTH): it gets no
// agents tools, so A to B is allowed but B to C never starts. Nothing in the
// prompt said so, and the model blamed its engine. This line names the
// limit and the fallback: do the work directly, and name the bot that should
// own anything it cannot do, so the requester can route it.

export interface NoCoordinationInput {
  /** Whether this turn has the agents tools. */
  agentsMounted: boolean;
  /** The turn came from a teammate's handoff and sits at the depth cap. */
  depthCapped: boolean;
  /** Whether this engine can mount the agents tools at all. */
  engineHasAgents: boolean;
  /** The engine's display name, for the engine case. */
  engineName: string;
}

export function noCoordinationPrompt(input: NoCoordinationInput): string {
  if (input.agentsMounted) return "";
  if (input.depthCapped) {
    return "\nTeammate handoffs: this request was handed to you by a teammate, and Atomic allows one handoff per request, so in this turn you have no tools to ask or assign other bots. Do the work yourself with your own tools. If part of it belongs to another bot, finish what you can and name that bot in your reply so the requester can route it. Say that the handoff limit applies, not that your engine cannot coordinate.";
  }
  if (!input.engineHasAgents) {
    return `\nTeammate handoffs: ${input.engineName} runs without Atomic's teammate tools, so in this turn you cannot ask or assign other bots. Do the work yourself. If a teammate should take part of it, say which one and suggest switching this conversation to an engine with teammate tools.`;
  }
  return "";
}
