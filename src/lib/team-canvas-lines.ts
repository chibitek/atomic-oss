import { CARD_HEIGHT, CARD_WIDTH, GAP, HEADER_HEIGHT, HIERARCHY_GAP, TEAM_PADDING, orderBots, type Point, type Tile } from "./team-canvas";
import type { TeamMapSection } from "./team-map";

export type Box = Pick<Tile, "x" | "y" | "width" | "height">;
export interface Curve { start: Point; first: Point; second: Point; end: Point }

const DETOUR = 56;
const SAMPLES = 24;
const ARROW_LENGTH = 9, ARROW_HALF_WIDTH = 4.5;
const LABEL_MARGIN = 4;
const LABEL_STEP = 14;
const ALONG = [0.5, 0.42, 0.58, 0.34, 0.66];
const round = (value: number) => Math.round(value * 100) / 100;

/** Where each bot's card sits on the canvas, in world coordinates. */
export function botCardBoxes(sections: readonly TeamMapSection[], tiles: readonly Tile[], orders: Record<string, string[]>): Map<string, Box> {
  const boxes = new Map<string, Box>();
  sections.forEach((section, index) => {
    const tile = tiles[index];
    if (!tile) return;
    const content = tile.height - HEADER_HEIGHT - TEAM_PADDING;
    [section.chiefs, section.members].filter((column) => column.length > 0).forEach((column, columnIndex) => {
      const height = column.length * (CARD_HEIGHT + GAP) - GAP;
      const top = tile.y + HEADER_HEIGHT + (content - height) / 2;
      const left = tile.x + TEAM_PADDING + columnIndex * (CARD_WIDTH + HIERARCHY_GAP);
      orderBots(column, Object.hasOwn(orders, section.key) ? orders[section.key] : [])
        .forEach((bot, row) => boxes.set(bot.id, { x: left, y: top + row * (CARD_HEIGHT + GAP), width: CARD_WIDTH, height: CARD_HEIGHT }));
    });
  });
  return boxes;
}

const curvePoint = ({ start, first, second, end }: Curve, t: number): Point => {
  const u = 1 - t;
  return {
    x: u * u * u * start.x + 3 * u * u * t * first.x + 3 * u * t * t * second.x + t * t * t * end.x,
    y: u * u * u * start.y + 3 * u * u * t * first.y + 3 * u * t * t * second.y + t * t * t * end.y,
  };
};

/** Whether the open segment (a, b) intersects the strict interior of `box` (Liang-Barsky). */
export function segmentCrossesBox(a: Point, b: Point, box: Box): boolean {
  const dx = b.x - a.x, dy = b.y - a.y;
  let t0 = 0, t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q > 0;
    const r = q / p;
    if (p < 0) {
      if (r >= t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r <= t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  return clip(-dx, a.x - box.x) && clip(dx, box.x + box.width - a.x)
    && clip(-dy, a.y - box.y) && clip(dy, box.y + box.height - a.y) && t0 < t1;
}

export const crossesBox = (points: readonly Point[], box: Box) =>
  points.some((point, index) => index > 0 && segmentCrossesBox(points[index - 1]!, point, box));

function crossedCount(curve: Curve, boxes: readonly Box[]): number {
  const points = Array.from({ length: SAMPLES + 1 }, (_, step) => curvePoint(curve, step / SAMPLES));
  return boxes.filter((box) => crossesBox(points, box)).length;
}

function directCurve(from: Box, to: Box): Curve {
  const sideBySide = from.x + from.width <= to.x || to.x + to.width <= from.x;
  const forward = sideBySide ? from.x < to.x : from.y < to.y;
  const anchor = (box: Box, leaving: boolean): Point => {
    const far = leaving === forward;
    return sideBySide
      ? { x: far ? box.x + box.width : box.x, y: box.y + box.height / 2 }
      : { x: box.x + box.width / 2, y: far ? box.y + box.height : box.y };
  };
  const start = anchor(from, true), end = anchor(to, false);
  const bend = sideBySide ? (end.x - start.x) / 2 : (end.y - start.y) / 2;
  return {
    start, end,
    first: sideBySide ? { x: start.x + bend, y: start.y } : { x: start.x, y: start.y + bend },
    second: sideBySide ? { x: end.x - bend, y: end.y } : { x: end.x, y: end.y - bend },
  };
}

function detours(from: Box, to: Box, blocking: readonly Box[]): Curve[] {
  const all = [from, to, ...blocking];
  const right = Math.max(...all.map((box) => box.x + box.width)), left = Math.min(...all.map((box) => box.x));
  const bottom = Math.max(...all.map((box) => box.y + box.height)), top = Math.min(...all.map((box) => box.y));
  const midY = (box: Box) => box.y + box.height / 2, midX = (box: Box) => box.x + box.width / 2;
  // The control coordinate that makes a cubic from a to b pass `target` at its middle.
  const control = (a: number, b: number, target: number, before: boolean) => {
    const required = (target - 0.125 * (a + b)) / 0.75;
    return before ? Math.min(target, required) : Math.max(target, required);
  };
  const sideways = (edge: (box: Box) => number, target: number, before: boolean): Curve => {
    const out = control(edge(from), edge(to), target, before);
    return { start: { x: edge(from), y: midY(from) }, first: { x: out, y: midY(from) }, second: { x: out, y: midY(to) }, end: { x: edge(to), y: midY(to) } };
  };
  const upDown = (edge: (box: Box) => number, target: number, before: boolean): Curve => {
    const out = control(edge(from), edge(to), target, before);
    return { start: { x: midX(from), y: edge(from) }, first: { x: midX(from), y: out }, second: { x: midX(to), y: out }, end: { x: midX(to), y: edge(to) } };
  };
  return [DETOUR, DETOUR * 2.5, DETOUR * 5].flatMap((pad) => [
    upDown((box) => box.y, top - pad, true),
    upDown((box) => box.y + box.height, bottom + pad, false),
    sideways((box) => box.x + box.width, right + pad, false),
    sideways((box) => box.x, left - pad, true),
  ]);
}

const curveLength = ({ start, first, second, end }: Curve) =>
  Math.hypot(first.x - start.x, first.y - start.y) + Math.hypot(second.x - first.x, second.y - first.y) + Math.hypot(end.x - second.x, end.y - second.y);

/** Straight between two teams, or around `others` when one is in the way. */
export function routeCurve(from: Box, to: Box, others: readonly Box[]): Curve {
  const direct = directCurve(from, to), blocked = crossedCount(direct, others);
  if (!blocked) return direct;
  const all = [from, to, ...others];
  const best = detours(from, to, others)
    .map((candidate) => ({ candidate, hits: crossedCount(candidate, all), length: curveLength(candidate) }))
    .sort((a, b) => a.hits - b.hits || a.length - b.length)[0];
  return best && best.hits < blocked ? best.candidate : direct;
}

export const curvePath = ({ start, first, second, end }: Curve): string =>
  `M ${round(start.x)} ${round(start.y)} C ${round(first.x)} ${round(first.y)}, ${round(second.x)} ${round(second.y)}, ${round(end.x)} ${round(end.y)}`;

export const polylinePath = (points: readonly Point[]): string =>
  points.map((point, index) => `${index ? "L" : "M"}${round(point.x)} ${round(point.y)}`).join(" ");

/** A small filled triangle at `end`, pointing away from `from`. */
export function arrowHead(from: Point, end: Point): string {
  const length = Math.hypot(end.x - from.x, end.y - from.y) || 1;
  const dx = (end.x - from.x) / length, dy = (end.y - from.y) / length;
  const baseX = end.x - dx * ARROW_LENGTH, baseY = end.y - dy * ARROW_LENGTH;
  return `M ${round(end.x)} ${round(end.y)} L ${round(baseX - dy * ARROW_HALF_WIDTH)} ${round(baseY + dx * ARROW_HALF_WIDTH)} L ${round(baseX + dy * ARROW_HALF_WIDTH)} ${round(baseY - dx * ARROW_HALF_WIDTH)} Z`;
}

/** The spot nearest the curve's middle, on it or just beside it, where a label covers no team. */
export function labelSpot(curve: Curve, size: { width: number; height: number }, boxes: readonly Box[]): Point {
  const along = ALONG.map((t) => curvePoint(curve, t)), beside = size.width / 2 + LABEL_STEP;
  const clear = (spot: Point) => {
    const left = spot.x - size.width / 2 - LABEL_MARGIN, right = spot.x + size.width / 2 + LABEL_MARGIN;
    const top = spot.y - size.height / 2 - LABEL_MARGIN, bottom = spot.y + size.height / 2 + LABEL_MARGIN;
    return !boxes.some((box) => left < box.x + box.width && box.x < right && top < box.y + box.height && box.y < bottom);
  };
  return [...along, ...along.flatMap((spot) => [{ x: spot.x - beside, y: spot.y }, { x: spot.x + beside, y: spot.y }])].find(clear) ?? along[0]!;
}
