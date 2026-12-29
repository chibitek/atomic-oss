// "[accounts] <instance> signed out" and "[accounts] <instance> signed in as
// <email>" in the server log, once per change. On 2026-12-23 three Claude
// accounts were signed out with nothing to say when or which; this is the
// trail for the next time.
//
// The line carries the instance id and the display identity the engine
// reports (server/contracts.ts, ProviderSnapshot.account): never a token, a
// key or a path. State is kept in memory, so each engine's sign-in is
// recorded once after a restart, which also dates the trail.
import type { ProviderSnapshot } from "./contracts.ts";

export interface SignInSighting {
  instanceId: string;
  snapshot: Pick<ProviderSnapshot, "state" | "authenticated" | "account">;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 200);

export class AccountSignInLog {
  /** Per instance: the identity it is signed in as ("" when it reports
   * none), or null when signed out. */
  private readonly last = new Map<string, string | null>();
  private readonly write: (line: string) => void;

  constructor(write: (line: string) => void = (line) => console.error(line)) {
    this.write = write;
  }

  note(engines: readonly SignInSighting[]): void {
    for (const { instanceId, snapshot } of engines) {
      // A missing CLI or an engine that cannot say is not a sign-out.
      if (snapshot.state !== "available" || typeof snapshot.authenticated !== "boolean") continue;
      const now = snapshot.authenticated ? oneLine(snapshot.account?.email ?? snapshot.account?.organization ?? "") : null;
      const before = this.last.get(instanceId);
      if (before === now) continue;
      this.last.set(instanceId, now);
      // Signed out the first time it is seen is not a change to record.
      if (now === null && before === undefined) continue;
      const name = oneLine(instanceId);
      this.write(now === null ? `[accounts] ${name} signed out` : now ? `[accounts] ${name} signed in as ${now}` : `[accounts] ${name} signed in`);
    }
  }
}
