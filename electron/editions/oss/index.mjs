// Open-source edition stubs: Stiki sign-in, Team Room links and Nexus relay
// are not present in the OSS tree.
export function createStikiSignIn() {
  const signedOut = Object.freeze({ signedIn: false, status: "signed-out", user: null, org: null });
  return {
    start() {},
    state() { return signedOut; },
    serverSession() { return null; },
    async begin() { return { ok: false, reason: "unsupported" }; },
    cancel() {},
    async signOut() {},
    async accessToken() { return null; },
    async refreshNow() { return null; },
    async handleCallback() { return false; },
    onChange() { return () => {}; },
    dispose() {},
  };
}

export function decodeStikiTokenRequest() { return null; }
export function stikiCallbackFromCommandLine() { return null; }
export function stikiCallbackFromDeepLink() { return null; }
export function stikiSessionMessage(session, requestId) {
  return { type: "openmausbot:stiki-session", ...(requestId ? { requestId } : {}), session: session ?? null };
}
export function stikiTokenRequestWantsRefresh() { return false; }

export function teamRoomJoinLinkFromCommandLine() { return null; }
export function teamRoomJoinLinkFromDeepLink() { return null; }

export function wakeNexusRelay() {}
