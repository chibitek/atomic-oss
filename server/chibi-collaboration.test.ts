import { afterEach, describe, expect, it } from "vitest";
import { canReachPeer, peerAllowed, reachablePeers, routeTeammates, setCollaborationReader } from "./peer-roster.ts";
import { parseConfigPatch } from "./config.ts";
import { withChibiCoordination, CHIBI_COORDINATION_RULE } from "../shared/chibi-coordination.ts";
import { buildSystemPrompt } from "./system-prompt.ts";

const a = { id: "a", name: "Aster", section: "Work" };
const b = { id: "b", name: "Birch", section: "Work" };
const chibi = { id: "primary", name: "Chibi", builtin: "chibi", chiefOfStaff: true };
afterEach(() => setCollaborationReader(() => false));
describe("Chibi coordination", () => {
  it("defaults to Chibi only, including existing bots and same-team chiefs", () => {
    expect(reachablePeers([a, b, chibi], a)).toEqual([chibi]);
    expect(canReachPeer({ ...a, chiefOfStaff: true }, b)).toBe(false);
    expect(canReachPeer(chibi, a)).toBe(true);
    expect(canReachPeer(a, { ...b, name: "Chibi" })).toBe(false);
    expect(routeTeammates([a, b, chibi], a, [b.id], "Review", true)).toMatchObject({ botIds: [chibi.id] });
  });
  it("reads the workspace opt-in again at dispatch and preserves privacy and peer lists", () => {
    let enabled = true;
    setCollaborationReader(() => enabled);
    expect(canReachPeer(a, b)).toBe(true);
    expect(canReachPeer(a, { ...b, visibility: { people: ["reader@example.test"] } })).toBe(false);
    expect(canReachPeer({ ...a, peers: [] }, b)).toBe(false);
    expect(canReachPeer(a, { ...b, personal: true })).toBe(false);
    expect(canReachPeer(a, { ...b, section: "Other" })).toBe(false);
    enabled = false;
    expect(peerAllowed(a, b)).toBe(false);
  });
  it("accepts only boolean workspace settings", () => {
    expect(parseConfigPatch({ features: { allBotCollaboration: true } })).toEqual({ features: { allBotCollaboration: true } });
    expect(() => parseConfigPatch({ features: { allBotCollaboration: "true" } })).toThrow();
  });
  it("adds the rule once to future SOULs and every current bot prompt", () => {
    const soul = withChibiCoordination("Existing instructions");
    expect(soul).toContain("Existing instructions");
    expect(withChibiCoordination(soul)).toBe(soul);
    expect(buildSystemPrompt("Aster", "Existing instructions", []).text).toContain(CHIBI_COORDINATION_RULE);
  });
});
