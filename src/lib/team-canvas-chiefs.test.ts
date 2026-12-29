import { describe, expect, it } from "vitest";
import { PRIMARY_BOT_BUILTIN } from "../../shared/primary-bot";
import { teamSize } from "./team-canvas";
import { canLeadTeam, chainRows, chiefLeads, chiefLines, layoutChain, withLead, type ChiefBot, type ChiefLead } from "./team-canvas-chiefs";
import { botCardBoxes } from "./team-canvas-lines";
import { buildTeamMapSections } from "./team-map";

const chief = (id: string, section: string, managedSections: string[] = [], extra: Partial<ChiefBot> = {}): ChiefBot =>
  ({ id, name: id, section, chiefOfStaff: true, managedSections, ...extra });
const member = (id: string, section: string): ChiefBot => ({ id, name: id, section });
const chibi = chief("chibi", "", [], { builtin: PRIMARY_BOT_BUILTIN });
const lead = (from: string, to: string, botId = `${from}-chief`): ChiefLead => ({ botId, name: botId, from, to, locked: false });
const drawn = (bots: ChiefBot[]) => {
  const sections = buildTeamMapSections(bots);
  const keys = sections.map((section) => section.key), leads = chiefLeads(sections);
  const tiles = layoutChain(keys, sections.map(teamSize), chainRows(keys, leads)!);
  return { tiles, lines: chiefLines(leads, tiles, botCardBoxes(sections, tiles, {})) };
};
const numbers = (path: string) => path.match(/-?\d+(?:\.\d+)?/g)!.map(Number);

describe("chiefLeads", () => {
  it("names each team a Chief leads besides its own, and only the ones on the map", () => {
    const sections = buildTeamMapSections([chief("Gia", "Brand", ["Sales", "Gone", "Brand"]), chief("Sal", "Sales", ["Sales"]), member("ben", "Sales")]);
    expect(chiefLeads(sections)).toEqual([{ botId: "Gia", name: "Gia", from: "Brand", to: "Sales", locked: false }]);
  });

  it("puts Chibi over every team with no grant, directly or through the Chief that leads it", () => {
    const sections = buildTeamMapSections([chief("Sal", "Sales", ["Ops"]), member("cy", "Ops"), chibi]);
    expect(chiefLeads(sections).map(({ botId, to, locked }) => [botId, to, locked])).toEqual([["chibi", "Sales", true], ["Sal", "Ops", false]]);
  });

  it("still ties two teams that lead each other to Chibi, once", () => {
    const sections = buildTeamMapSections([chibi, chief("A", "a", ["b"]), chief("B", "b", ["a"])]);
    expect(chiefLeads(sections).filter((item) => item.locked).map((item) => item.to)).toEqual(["a"]);
  });

  it("leaves out a bot that is not a Chief", () => {
    expect(chiefLeads(buildTeamMapSections([{ ...chief("Ben", "Ops", ["Sales"]), chiefOfStaff: false }, chief("Sal", "Sales")]))).toEqual([]);
  });
});

describe("canLeadTeam", () => {
  const sal = chief("Sal", "Sales", ["Ops"]);
  const sections = buildTeamMapSections([chibi, sal, member("cy", "Ops"), member("mo", "Marketing")]);
  it("allows a team the Chief does not lead yet", () => expect(canLeadTeam(sal, "Marketing", sections)).toBe(true));
  it("refuses its own team, one it leads, an unknown one, Chibi's team, and Chibi itself", () => {
    for (const team of ["Sales", "Ops", "Gone", ""]) expect(canLeadTeam(sal, team, sections)).toBe(false);
    expect(canLeadTeam(chibi, "Sales", sections)).toBe(false);
    expect(canLeadTeam(member("cy", "Ops"), "Sales", sections)).toBe(false);
  });
});

it("withLead adds a team once and takes only that one out", () => {
  expect(withLead({ managedSections: ["Ops", "Sales"] }, "Sales", true)).toEqual(["Ops", "Sales"]);
  expect(withLead({ managedSections: ["Ops", "Sales"] }, "Ops", false)).toEqual(["Sales"]);
  expect(withLead({}, "Ops", false)).toEqual([]);
});

describe("chainRows", () => {
  it("puts every team below all those in charge of it, and the rest last", () => {
    expect(chainRows(["Marketing", "Brand", "Loose", "", "Label"], [lead("", "Brand"), lead("", "Label"), lead("Brand", "Marketing"), lead("", "Marketing")]))
      .toEqual([[""], ["Brand", "Label"], ["Marketing", "Loose"]]);
  });

  it("is null with nobody in charge of another team, and ends for two that lead each other", () => {
    expect(chainRows(["A", "B"], [])).toBeNull();
    expect(chainRows(["A", "B"], [lead("A", "B"), lead("B", "A")])).toEqual([["A"], ["B"]]);
  });

  it("wraps a wide row", () => {
    expect(chainRows(["", "1", "2", "3", "4", "5"], ["1", "2", "3", "4", "5"].map((key) => lead("", key)))).toEqual([[""], ["1", "2", "3", "4"], ["5"]]);
  });
});

describe("chiefLines", () => {
  it("runs down from the Chief's card to the top of each team it leads", () => {
    const { tiles, lines } = drawn([chibi, chief("Bo", "Brand"), member("ann", "Brand"), chief("Lu", "Label")]);
    const top = tiles.find((tile) => tile.key === "")!;
    expect(lines.map((line) => line.key)).toEqual(["chibi:Brand", "chibi:Label"]);
    for (const line of lines) {
      const target = tiles.find((tile) => tile.key === line.to)!;
      const [, startY, ...rest] = numbers(line.path);
      expect(target.y).toBeGreaterThan(top.y + top.height);
      expect(startY).toBeLessThan(top.y + top.height);
      expect(rest.at(-1)).toBe(target.y);
    }
  });

  it.each([5, 6, 7, 8, 9])("reaches %i teams in rows through no team on the way", (count) => {
    const names = Array.from({ length: count }, (_, index) => String(index + 1));
    const { tiles, lines } = drawn([chibi, ...names.map((name) => member(`bot-${name}`, name))]);
    expect(lines).toHaveLength(count);
    for (const line of lines) {
      expect(line.path).not.toContain("C");
      const points = numbers(line.path);
      for (const tile of tiles.filter((item) => item.key && item.key !== line.to)) {
        for (let index = 0; index < points.length - 2; index += 2) {
          for (let step = 0; step <= 50; step++) {
            const x = points[index]! + (points[index + 2]! - points[index]!) * step / 50, y = points[index + 1]! + (points[index + 3]! - points[index + 1]!) * step / 50;
            expect(x > tile.x && x < tile.x + tile.width && y > tile.y && y < tile.y + tile.height).toBe(false);
          }
        }
      }
    }
  });

  it("keeps two Chiefs' names on one team apart", () => {
    const { lines } = drawn([chief("Bo", "Brand", ["Marketing"]), chief("Lu", "Label", ["Marketing"]), member("mo", "Marketing")]);
    expect(lines).toHaveLength(2);
    expect(Math.abs(lines[0]!.label.x - lines[1]!.label.x)).toBeGreaterThanOrEqual(90);
  });

  it("curves to a team placed beside or above its Chief", () => {
    const tiles = [{ key: "", x: 0, y: 400, width: 276, height: 210 }, { key: "Ops", x: 600, y: 0, width: 276, height: 210 }];
    expect(chiefLines([lead("", "Ops", "Gia")], tiles, new Map([["Gia", { x: 20, y: 464, width: 236, height: 126 }]]))[0]!.path).toContain("C");
  });
});
