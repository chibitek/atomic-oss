// Erick's rule (2026-10-27): same-team bots talk directly; across teams a
// bot goes through its orchestrator unless the owner granted it that team;
// an external room admits people and each person's own orchestrator only.
import { beforeEach, afterEach, describe, expect, it } from "vitest";

import { EXTERNAL_ROOM_MAX_HUMANS, externalRoomBotProblem, externalRoomHumanProblem } from "./external-room.ts";
import { setCollaborationReader, orchestratorFor, routeTeammates, type RosterMember } from "./peer-roster.ts";

const builder: RosterMember = { id: "builder", name: "Builder", section: "Build" };
const tester: RosterMember = { id: "tester", name: "Tester", section: "Build" };
const designer: RosterMember = { id: "designer", name: "Designer", section: "Studio" };
const buildChief: RosterMember = { id: "build-chief", name: "Build Chief", section: "Build", chiefOfStaff: true, managedSections: ["Build"] };
const chibi: RosterMember = { id: "chibi", name: "Chibi", builtin: "chibi", chiefOfStaff: true };
const fleet = [builder, tester, designer, buildChief, chibi];

describe("team messaging rule", () => {
  beforeEach(() => setCollaborationReader(() => true));
  afterEach(() => setCollaborationReader(() => false));
  it("lets a bot message its own team directly", () => {
    expect(routeTeammates(fleet, builder, ["tester"], "Review this", true)).toEqual({ botIds: ["tester"], message: "Review this" });
  });

  it("hands a message to another team's bot to the sender's orchestrator", () => {
    expect(orchestratorFor(fleet, builder)?.id).toBe("chibi");
    const byId = routeTeammates(fleet, builder, ["designer"], "Need a mockup", true);
    if ("error" in byId) throw new Error(byId.error);
    expect(byId.botIds).toEqual(["chibi"]);
    expect(byId.message).toContain("Designer (id: designer)");
    expect(byId.message.endsWith("Need a mockup")).toBe(true);
    expect(byId.relayed).toContain("Chibi");
    // A name the sender cannot see in its roster takes the same route.
    const byName = routeTeammates(fleet, builder, ["Designer"], "Need a mockup", true);
    expect("error" in byName ? byName.error : byName.botIds).toEqual(["chibi"]);
  });

  it("does not relay around explicit peer or audience restrictions", () => {
    const restricted = { ...builder, peers: [buildChief.id, chibi.id] };
    const privateTarget = { ...designer, visibility: { people: ["ana@example.com"] } };
    for (const [sender, target] of [[restricted, designer], [builder, privateTarget]] as const) {
      for (const raw of [target.id, target.name]) {
        const result = routeTeammates([sender, target, buildChief, chibi], sender, [raw], "Hello", true);
        if (!("error" in result)) {
          expect(result.relayed).toBeUndefined();
          expect(result.botIds).toEqual([target.id]); // the endpoint still applies peerAllowed
        }
      }
    }
  });

  it("falls back to Chibi when no Chief manages the sender's team", () => {
    const loner: RosterMember = { id: "loner", name: "Loner", section: "Solo" };
    const routed = routeTeammates([...fleet, loner], loner, ["designer"], "Hello", true);
    expect("error" in routed ? routed.error : routed.botIds).toEqual(["chibi"]);
  });

  it("never relays into a room (the room check refuses it) and refuses unknown bots", () => {
    expect(routeTeammates(fleet, builder, ["designer"], "Hi", false)).toEqual({ botIds: ["designer"], message: "Hi" });
    expect(routeTeammates(fleet, builder, ["nobody"], "Hi", true)).toHaveProperty("error");
  });

  it("lets a bot the owner granted the other team message it directly", () => {
    const invited: RosterMember = { ...buildChief, managedSections: ["Build", "Studio"] };
    expect(routeTeammates([...fleet, invited], invited, ["designer"], "Need a mockup", true))
      .toEqual({ botIds: ["designer"], message: "Need a mockup" });
  });
});

describe("external room admission", () => {
  const guests = [
    { email: "ana@example.com", orchestratorId: "chibi" },
    { email: "ben@example.org", orchestratorId: "build-chief" },
  ];

  it("admits each person's own orchestrator and rejects any other bot", () => {
    expect(externalRoomBotProblem(guests, chibi)).toBeUndefined();
    expect(externalRoomBotProblem(guests, buildChief)).toBeUndefined();
    expect(externalRoomBotProblem(guests, builder)).toMatch(/orchestrator only/);
    // Naming a specialist as someone's orchestrator does not make it one.
    expect(externalRoomBotProblem([{ email: "cy@example.net", orchestratorId: "tester" }], tester)).toMatch(/orchestrator only/);
  });

  it(`caps the room at ${EXTERNAL_ROOM_MAX_HUMANS} people`, () => {
    const full = ["a", "b", "c", "d"].map(name => ({ email: `${name}@example.com`, orchestratorId: "chibi" }));
    expect(EXTERNAL_ROOM_MAX_HUMANS).toBe(4);
    expect(externalRoomHumanProblem(full.slice(0, 3), "d@example.com")).toBeUndefined();
    expect(externalRoomHumanProblem(full, "e@example.com")).toMatch(/at most 4 people/);
    expect(externalRoomHumanProblem(full, "A@example.com")).toBeUndefined();
  });
});
