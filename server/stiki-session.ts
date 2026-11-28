// Atomic's Chibitek (Stiki) sign-in, as the rest of the server sees it.
//
// The sign-in itself (Mochii task 7649ec2b) runs in Electron main
// (electron/stiki-signin.mjs): PKCE public client, tokens in the OS-encrypted
// credential store, refreshed there, shown in Settings. The desktop server
// registers server/stiki-desktop-session.ts with `setStikiSessionSource`.
// This module is the seam: Team Rooms (server/team-rooms/) and the Chibitek
// MCP servers (server/chibitek-mcp-credentials.ts) read the signed-in person
// only through `stikiSession()`. Without a source (plain
// Node, or nobody signed in) Atomic is signed out and Team Rooms stay off;
// everything else in Atomic keeps working.
//
// The token is the Stiki access token (RS256, issuer auth.example.invalid).
// Atomic never decides anything from it: the rooms backend verifies it.

export interface StikiIdentity {
  /** Stiki user id (`sub`). */
  userId: string;
  /** Display name from the token. Shown, never used to decide anything. */
  name: string;
  /** Verified Stiki org id (`org_id`): the person's realm. */
  orgId: string | null;
  orgName: string | null;
}

export interface StikiSessionSource {
  /** A current, unexpired Stiki access token, refreshed by the source; null
   * when signed out. */
  accessToken(): Promise<string | null>;
  /** A server refused the current token: refresh it now if the source can
   * (rate-limited by the source), then answer like accessToken(). */
  refresh?(): Promise<string | null>;
  /** Who is signed in, from the last verified token; null when signed out. */
  identity(): StikiIdentity | null;
  /** Called whenever the person signs in, out, or switches accounts. Returns
   * an unsubscribe function. */
  onChange(listener: () => void): () => void;
}

const SIGNED_OUT: StikiSessionSource = {
  accessToken: async () => null,
  identity: () => null,
  onChange: () => () => {},
};

let source: StikiSessionSource = SIGNED_OUT;
const relays = new Set<() => void>();
let detach: () => void = () => {};

/** The current sign-in. */
export function stikiSession(): StikiSessionSource {
  return source;
}

export function stikiSignedIn(): boolean {
  return source.identity() !== null;
}

/** Registered once by the sign-in implementation (7649ec2b), or by a test.
 * Pass null to go back to signed out. */
export function setStikiSessionSource(next: StikiSessionSource | null): void {
  detach();
  source = next ?? SIGNED_OUT;
  detach = source.onChange(() => { for (const listener of relays) listener(); });
  for (const listener of relays) listener();
}

/** Listen for sign-in changes, whichever source is registered. */
export function onStikiSessionChange(listener: () => void): () => void {
  relays.add(listener);
  return () => relays.delete(listener);
}
