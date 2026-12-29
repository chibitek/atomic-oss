// The bot's `swarm` tool: it proposes, and a card appears. No tool can press Run.
type SwarmApi = (path: string, init: { method: string; body: string }) => Promise<Record<string, unknown>>;

export const SWARM_TOOL = {
  name: "swarm",
  description:
    "Propose a swarm: many independent parts of one job, run in parallel threads of yours, with one merged result back here. Use it when the person asks for a swarm or the job is clearly many independent items. Split the job yourself unless they gave a list; if it lives in Mochii, Nexus or another connected app, read it there first. Parts have your usual connections. Nothing runs until the person presses Run on the card, so end your turn after calling this.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      task: { type: "string", description: "What this swarm is for, one short line." },
      instructions: { type: "string", description: "Complete instructions for every part, which does not see this conversation. Name any connected app to use." },
      items: { type: "array", items: { type: "string" }, minItems: 2, description: "One per part, with any id or link it needs." },
    },
    required: ["task", "instructions", "items"],
  },
};

export async function callSwarmTool(args: Record<string, unknown>, api: SwarmApi): Promise<{ text: string; isError?: boolean }> {
  const task = String(args.task ?? "").trim();
  const instructions = String(args.instructions ?? "").trim();
  const items = Array.isArray(args.items) ? args.items.map((item) => String(item ?? "").trim()).filter(Boolean) : [];
  if (!task || !instructions || items.length === 0) return { text: "swarm needs task, instructions and items, one item per part.", isError: true };
  const r = await api("/api/internal/swarms", { method: "POST", body: JSON.stringify({ task, instructions, items }) });
  if (r.error) return { text: `Couldn't propose that swarm: ${String(r.error)}`, isError: true };
  const cut = Number(r.requested) > Number(r.total) ? ` Only the first ${String(r.total)} of the ${String(r.requested)} you listed fit in one swarm.` : "";
  return { text: `Swarm proposed: ${String(r.total)} parts, up to ${String(r.parallel)} at once.${cut} A card with Run, Edit and Cancel is in the chat. Nothing runs until the person presses Run: say so in one short line and end your turn; do not do the work here.` };
}
