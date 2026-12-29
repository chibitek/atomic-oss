import { isPrimaryBot } from "../../shared/primary-bot";
import type { Point, Tile } from "./team-canvas";
import { arrowHead, crossesBox, curvePath, labelSpot, polylinePath, routeCurve, type Box } from "./team-canvas-lines";
import type { TeamMapSection } from "./team-map";

/** A Chief of Staff in charge of a team other than its own. */
export interface ChiefLead {
  botId: string;
  name: string;
  /** The Chief's own team. */
  from: string;
  to: string;
  /** Chibi reaches every team by role, so this line can't be taken off. */
  locked: boolean;
}

export interface ChiefLine extends ChiefLead {
  key: string;
  path: string;
  arrow: string;
  label: Point;
}

export interface ChiefBot {
  id: string;
  name: string;
  section?: string;
  chiefOfStaff?: boolean;
  managedSections?: string[];
  builtin?: string;
}
type ChiefSection = Pick<TeamMapSection, "key"> & { chiefs: readonly ChiefBot[] };

const ROW_GAP = 88;
const COLUMN_GAP = 56;
const ROW_MAX = 4;
/** From a line's level stretch down to the team it ends at: room for the Chief's name between them. */
const DROP = 42;
const LANE = 6;
export const CHIEF_LABEL = { width: 140, height: 22 } as const;

const leadsTeam = (bot: ChiefBot, team: string) =>
  isPrimaryBot(bot) || (bot.managedSections ?? []).some((name) => name.trim() === team);

/** Every line the map draws. Chibi reaches every team, so its lines stop where another Chief's begin: a team that
 * Chibi already reaches through one of them gets no second line. */
export function chiefLeads(sections: readonly ChiefSection[]): ChiefLead[] {
  const all = sections.flatMap((section) => section.chiefs.filter((bot) => bot.chiefOfStaff).flatMap((bot) => sections
    .filter((other) => other.key !== section.key && leadsTeam(bot, other.key))
    .map((other) => ({ botId: bot.id, name: bot.name, from: section.key, to: other.key, locked: isPrimaryBot(bot) }))));
  const own = all.filter((lead) => lead.locked), others = all.filter((lead) => !lead.locked);
  const led = new Set(others.map((lead) => lead.to));
  const reached = new Set<string>();
  const reach = (team: string) => {
    if (reached.has(team)) return;
    reached.add(team);
    for (const lead of others) if (lead.from === team) reach(lead.to);
  };
  const direct = new Set<ChiefLead>();
  // Teams nobody else leads come first; two teams that only lead each other still get one line between them.
  for (const lead of [...own.filter(({ to }) => !led.has(to)), ...own]) {
    if (reached.has(lead.to)) continue;
    direct.add(lead);
    reach(lead.to);
  }
  return [...own.filter((lead) => direct.has(lead)), ...others];
}

/** Whether the map may put `bot` in charge of `team`: never Chibi, whose reach is fixed, and never over Chibi's own team. */
export function canLeadTeam(bot: ChiefBot, team: string, sections: readonly ChiefSection[]): boolean {
  if (!bot.chiefOfStaff || isPrimaryBot(bot) || (bot.section?.trim() ?? "") === team || leadsTeam(bot, team)) return false;
  const target = sections.find((section) => section.key === team);
  return target !== undefined && !target.chiefs.some(isPrimaryBot);
}

/** `bot.managedSections` with `team` added or taken out. */
export function withLead(bot: Pick<ChiefBot, "managedSections">, team: string, lead: boolean): string[] {
  const others = (bot.managedSections ?? []).filter((name) => name.trim() !== team);
  return lead ? [...others, team] : others;
}

/** Teams in rows, each below every team whose Chief is in charge of it; those outside the chain end the last row.
 * Two Chiefs in charge of each other's teams keep the map's order. Null when no Chief leads another team. */
export function chainRows(keys: readonly string[], leads: readonly ChiefLead[]): string[][] | null {
  if (!leads.length) return null;
  const below = new Map<string, string[]>();
  for (const { from, to } of leads) below.set(from, [...(below.get(from) ?? []), to]);
  const led = new Set(leads.map((lead) => lead.to));
  const inChain = new Set(leads.flatMap((lead) => [lead.from, lead.to]));
  const order: string[] = [];
  const kept: Array<[string, string]> = [];
  const open = new Set<string>(), done = new Set<string>();
  const visit = (key: string) => {
    open.add(key);
    for (const next of below.get(key) ?? []) {
      if (open.has(next)) continue;
      kept.push([key, next]);
      if (!done.has(next)) visit(next);
    }
    open.delete(key);
    done.add(key);
    order.unshift(key);
  };
  for (const key of [...keys.filter((name) => !led.has(name)), ...keys]) if (inChain.has(key) && !done.has(key)) visit(key);
  const depth = new Map(order.map((key) => [key, 0]));
  for (const key of order) for (const [from, to] of kept) if (from === key) depth.set(to, Math.max(depth.get(to)!, depth.get(from)! + 1));
  const last = Math.max(...depth.values());
  const rows: string[][] = [];
  for (let level = 0; level <= last; level++) rows.push(keys.filter((key) => depth.get(key) === level));
  rows[last]!.push(...keys.filter((key) => !inChain.has(key)));
  return rows.flatMap((row) => Array.from({ length: Math.ceil(row.length / ROW_MAX) }, (_, index) => row.slice(index * ROW_MAX, (index + 1) * ROW_MAX)));
}

/** Each row centred under the one above, in the order `keys` gives. */
export function layoutChain(keys: readonly string[], sizes: ReadonlyArray<{ width: number; height: number }>, rows: readonly string[][]): Tile[] {
  const sizeOf = new Map(keys.map((key, index) => [key, sizes[index]!]));
  const rowWidth = (row: readonly string[]) => row.reduce((sum, key) => sum + sizeOf.get(key)!.width, COLUMN_GAP * (row.length - 1));
  const width = Math.max(...rows.map(rowWidth));
  const placed = new Map<string, Point>();
  let y = 40;
  for (const row of rows) {
    let x = 40 + (width - rowWidth(row)) / 2;
    for (const key of row) {
      placed.set(key, { x, y });
      x += sizeOf.get(key)!.width + COLUMN_GAP;
    }
    y += Math.max(...row.map((key) => sizeOf.get(key)!.height)) + ROW_GAP;
  }
  return keys.map((key) => ({ key, ...placed.get(key)!, ...sizeOf.get(key)! }));
}

/** A line from each Chief's card to every other team it is in charge of: straight down and across when that
 * team sits lower, as in an org chart, and a curve around the teams between them anywhere else. */
export function chiefLines(leads: readonly ChiefLead[], tiles: readonly Tile[], cards: ReadonlyMap<string, Box>): ChiefLine[] {
  const tileOf = new Map(tiles.map((tile) => [tile.key, tile]));
  const chiefs = [...new Set(leads.map((lead) => lead.botId))];
  return leads.flatMap((lead) => {
    const from = tileOf.get(lead.from), to = tileOf.get(lead.to), card = cards.get(lead.botId);
    if (!from || !to || !card) return [];
    const others = tiles.filter((tile) => tile !== from && tile !== to);
    const arriving = leads.filter((other) => other.to === lead.to);
    const spread = Math.min(CHIEF_LABEL.width + 8, to.width / (arriving.length + 1));
    const endX = to.x + to.width / 2 + (arriving.indexOf(lead) - (arriving.length - 1) / 2) * spread;
    const startX = card.x + card.width / 2;
    const fromBottom = from.y + from.height;
    const covered = [...cards.values()].some((other) => other !== card
      && other.x < startX && startX < other.x + other.width && other.y > card.y && other.y < fromBottom);
    const start = { x: startX, y: covered ? fromBottom : card.y + card.height };
    const end = { x: endX, y: to.y };
    const lane = to.y - DROP - (chiefs.indexOf(lead.botId) % 4) * LANE;
    const named = { ...lead, key: `${lead.botId}:${lead.to}` };
    if (lane > fromBottom) {
      const out = Math.min(...tiles.filter((tile) => tile.y > fromBottom).map((tile) => tile.y)) - DROP;
      const last = [{ x: endX, y: lane }, end];
      const round = (sideX: number) => [start, { x: startX, y: out }, { x: sideX, y: out }, { x: sideX, y: lane }, ...last];
      const gaps = tiles.flatMap((tile) => [tile.x - COLUMN_GAP / 2, tile.x + tile.width + COLUMN_GAP / 2]).sort((a, b) => Math.abs(a - endX) - Math.abs(b - endX));
      const route = [[start, { x: startX, y: lane }, ...last], ...gaps.map(round)]
        .find((points) => !others.some((tile) => crossesBox(points, tile)));
      if (route) {
        return [{ ...named, path: polylinePath(route), arrow: arrowHead(last[0]!, end), label: { x: endX, y: to.y - DROP / 2 - 2 } }];
      }
    }
    const curve = routeCurve(from, to, others);
    return [{ ...named, path: curvePath(curve), arrow: arrowHead(curve.second, curve.end), label: labelSpot(curve, CHIEF_LABEL, tiles) }];
  });
}
