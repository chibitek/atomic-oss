// Every request the iOS app makes must pass this proxy's allowlist. A route
// the app calls that the list lacks is a button that fails on the phone with
// "no route" while the same action works on the Mac ("Back to main chat",
// 2026-10-14). The few calls deliberately not reachable through the proxy are
// listed with why.
import { describe, expect, it } from "vitest";

import { denyReason } from "../src/routes.ts";
import { iosRequests } from "./ios-requests.ts";


const NOT_THROUGH_PROXY: Record<string, string> = {
  "POST /api/auth/pair": "direct-to-server pairing; the proxy pairs through /api/pair",
  "POST /api/auth/logout": "direct-to-server session; the proxy's device token is revoked on the computer",
  "GET /.well-known/openmausbot/environment": "direct-to-server probe of which build answers",
  "PUT /api/config": "API keys are changed on the computer only; the proxy refuses it with a sentence",
  "GET /api/repos": "returns local paths and remotes; needs a phone-safe names-and-ids view first",
  // Linking a repo from the phone (123f7c65) works on a direct pairing only.
  // Each of these reads or writes folders on the computer by absolute path,
  // or clones code onto it, so they wait for the same phone-safe view as
  // GET /api/repos before the proxy carries them.
  "GET /api/repos/discover": "lists git folders under any absolute path the caller names",
  "GET /api/repos/github": "lists every repository the computer's GitHub sign-in can reach, and clone jobs with local paths",
  "POST /api/repos/github/clone": "clones code onto the computer; a write that needs the owner at the computer",
  "PATCH /api/repos/threads/00000000-0000-4000-8000-000000000001": "sets a thread's repositories; depends on the refused GET /api/repos to choose them",
  "POST /api/repos/threads/00000000-0000-4000-8000-000000000001/link": "registers a folder by absolute path",
};


describe("the iOS app's requests", () => {
  const requests = iosRequests();

  it("finds the app's calls", () => {
    expect(requests.length).toBeGreaterThan(40);
  });

  it.each(requests.filter((request) => !(request in NOT_THROUGH_PROXY)))("%s passes the proxy", (request) => {
    const [method, path] = request.split(" ") as [string, string];
    expect(denyReason({ method, path, authenticated: true })).toBeNull();
  });

  it("lists only exceptions the app still makes", () => {
    for (const request of Object.keys(NOT_THROUGH_PROXY)) expect(requests).toContain(request);
  });
});
