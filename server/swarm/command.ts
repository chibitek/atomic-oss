// `/swarm <task>`: like /setup, a rewrite of this turn's text only; the transcript keeps what the person typed.
const SWARM_COMMAND = /^\/swarm(?:\s+|$)([\s\S]*)$/i;

export function expandSwarmTurnText(userText: string): string {
  const match = SWARM_COMMAND.exec(userText.trim());
  if (!match) return userText;
  const request = match[1]!.trim();
  return request
    ? `The person used /swarm for this request: ${request}\n\nCall the swarm tool now with it: their list as items when they gave one, otherwise split it into one item per independent part yourself. If the list lives in Mochii, Nexus or another connected app, read it there first. Do none of the work itself here.`
    : "The person used /swarm without a request. Ask them, in one short line, what they want run in parallel.";
}
