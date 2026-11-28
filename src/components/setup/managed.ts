// The organisation's setup defaults from its MDM profile (GoogleSignIn,
// GoogleDomain), read once through the desktop bridge. Defaults, not limits:
// every other plan stays addable. Outside the desktop app there is no profile.
import { useEffect, useState } from "react";
import type { GoogleSignInPolicy } from "@/lib/setup-wizard";

export interface ManagedSetup {
  googleSignIn: GoogleSignInPolicy;
  googleDomain: string | null;
}

export const UNMANAGED_SETUP: ManagedSetup = { googleSignIn: null, googleDomain: null };

/** Null while the answer is on its way, so a required sign-in never flashes past. */
export function useManagedSetup(): ManagedSetup | null {
  const bridge = typeof window !== "undefined" ? window.ogb?.managedSetup : undefined;
  const [managed, setManaged] = useState<ManagedSetup | null>(bridge ? null : UNMANAGED_SETUP);
  useEffect(() => {
    if (!bridge) return;
    let live = true;
    void bridge()
      .then((value) => live && setManaged({ googleSignIn: value?.googleSignIn ?? null, googleDomain: value?.googleDomain ?? null }))
      .catch(() => live && setManaged(UNMANAGED_SETUP));
    return () => {
      live = false;
    };
  }, [bridge]);
  return managed;
}

/** A required company sign-in that has not been done yet opens the wizard,
 * even for someone who already finished the old welcome. */
export function requiredSignInPending(managed: ManagedSetup | null, steps: Record<string, string> | undefined): boolean {
  return managed?.googleSignIn === "required" && steps?.google !== "done";
}
