// How much of a swarm runs at once on this computer. The person's own number wins; without one, it follows the memory
// installed, since every part is an engine process of its own.
import { SWARM_MAX_PARALLEL } from "../../shared/swarm.ts";

export const SWARM_MAX_PARTS = 200;
const AUTOMATIC_MAX = 10;
const GIB_PER_PART = 4;

export function swarmParallel(chosen: number | undefined, totalMemoryBytes: number): number {
  if (chosen !== undefined) return Math.min(SWARM_MAX_PARALLEL, Math.max(1, chosen));
  return Math.min(AUTOMATIC_MAX, Math.max(2, Math.floor(totalMemoryBytes / 1024 ** 3 / GIB_PER_PART)));
}
