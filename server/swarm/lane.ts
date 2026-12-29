// The swarm lane: parts run up to the swarm limit, apart from the bot's own thread limit, so a swarm never takes a place
// from the person's chats. Queued parts wait in the swarm store, never in a chat's queue, so the work of one step does
// not grow with the size of the swarm. Adapted from milind-soni/OpenMausBot server/burst/lane.ts (5932c8a940).

export interface SwarmLaneDeps<Slot> {
  /** The most parts running at once. */
  parallel(): number;
  /** Whether one more part may start beside the `running` ones. */
  hasRoom(running: number): boolean;
  /** The next queued part, taken. */
  next(): Slot | undefined;
  /** Starts it; `release` is called when it ends. */
  begin(slot: Slot): void;
}

export class SwarmLane<Slot> {
  private readonly deps: SwarmLaneDeps<Slot>;
  private running = 0;
  private pumping = false;
  private again = false;

  constructor(deps: SwarmLaneDeps<Slot>) {
    this.deps = deps;
  }

  /** A swarm thread ended: its place is free. */
  release(): void {
    this.running = Math.max(0, this.running - 1);
    this.pump();
  }

  /** Starts parts while there is a place. Never re-enters: a start that settles at once asks for one more pass. */
  pump(): void {
    if (this.pumping) { this.again = true; return; }
    this.pumping = true;
    try {
      do {
        this.again = false;
        while (this.running < this.deps.parallel() && this.deps.hasRoom(this.running)) {
          const slot = this.deps.next();
          if (slot === undefined) break;
          this.running += 1;
          this.deps.begin(slot);
        }
      } while (this.again);
    } finally {
      this.pumping = false;
    }
  }
}
