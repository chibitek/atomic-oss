// What a paired device is allowed to ask for.
//
// The default is deny, and that direction is the whole point: the sidecar
// sits in front of an API it does not own and cannot see the future of. A
// route that appears in the harness later is closed to phones until someone
// decides otherwise, because the alternative is that every upstream release
// silently widens what a lost phone can reach.
//
// This file used to claim that and not do it — it listed refusals and let
// everything else under `/api/` through. In the time between writing it and
// noticing, upstream added webhook triggers, connected-app authorisation and
// routines, all of which a paired phone could drive: minting an
// internet-reachable trigger, rotating a signing secret out from under
// whatever was sending to it, disconnecting a Google account. None of that
// was a decision anyone made. It was the default.
//
// So the list below is the surface, derived from what the app actually
// calls. Adding a feature to the phone means adding its route here, on
// purpose, in a diff someone can read. That cost is the feature.

/** A refusal to send back, or null to let the request through. */
export interface Denial {
  status: number;
  error: string;
}

/** One request, reduced to what the allowlist decides on. */
export interface RouteRequest {
  path: string;
  method: string;
  /** Whether the bearer token on the request matched a paired device. */
  authenticated: boolean;
}

/** The one companion route that crosses into full interactive desktop
 * control. Both the allowlist and capability gate consume this classifier so
 * their security decisions cannot drift apart. */
export const CLOUD_DESKTOP_JOIN_ROUTE = {
  method: "POST",
  path: /^\/api\/bots\/[\w-]+\/computer\/join$/,
} as const;

/** A POST whose response is file bytes. Keep this exact classifier shared
 * with the proxy: a `.json` document must not enter the ordinary JSON
 * scrub/re-serialise path and come back as different bytes. */
export const MESSAGE_FILE_ROUTE = {
  method: "POST",
  path: /^\/api\/threads\/[\w-]+\/messages\/[\w-]+\/file$/,
} as const;

export const CLOUD_DESKTOP_CONTROL_ROUTE = {
  method: "POST",
  path: /^\/api\/bots\/[\w-]+\/computer\/(?:control|screenshot|viewer-close|remote-frame|remote-input)$/,
} as const;

export function isCloudDesktopJoin(method: string, path: string): boolean {
  return method === CLOUD_DESKTOP_JOIN_ROUTE.method && CLOUD_DESKTOP_JOIN_ROUTE.path.test(path);
}

export function isMessageFileDownload(method: string, path: string): boolean {
  return method === MESSAGE_FILE_ROUTE.method && MESSAGE_FILE_ROUTE.path.test(path);
}

/** The desktop's broad bot and room edits. A phone reaches the harness as
 * the owner, so the harness's own display-fields-only filter for clients
 * never runs; the proxy opens these to the pin toggle alone by checking the
 * body itself (isPinOnlyBody) and forwarding exactly the bytes it checked. */
export const PIN_ONLY_ROUTE = {
  method: "PATCH",
  path: /^\/api\/(?:bots|groups)\/[\w-]+$/,
} as const;

export function isPinOnlyRoute(method: string, path: string): boolean {
  return method === PIN_ONLY_ROUTE.method && PIN_ONLY_ROUTE.path.test(path);
}

/** `{"pinned": true|false}` and nothing else. */
export function isPinOnlyBody(raw: Buffer): boolean {
  try {
    const body: unknown = JSON.parse(raw.toString("utf8"));
    return Boolean(body) && typeof body === "object" && !Array.isArray(body)
      && Object.keys(body as object).length === 1 && typeof (body as { pinned?: unknown }).pinned === "boolean";
  } catch {
    return false;
  }
}

/** The Terminal screen (docs/computer-terminal.md): open a shell, read its
 * output stream, type into it and close it. A shell is full control of the
 * place it runs, so the proxy applies a per-device capability check on top of
 * the allowlist, and the harness still refuses "This computer" unless the
 * owner turned that on in Settings. */
export const TERMINAL_ROUTES: ReadonlyArray<{ method: string; path: RegExp }> = [
  { method: "POST", path: /^\/api\/bots\/[\w-]+\/terminal$/ },
  { method: "GET", path: /^\/api\/terminal\/[\w-]+\/stream$/ },
  { method: "POST", path: /^\/api\/terminal\/[\w-]+\/input$/ },
  { method: "DELETE", path: /^\/api\/terminal\/[\w-]+$/ },
];

export function isTerminalAccess(method: string, path: string): boolean {
  return TERMINAL_ROUTES.some((route) => route.method === method && route.path.test(path));
}

export function isCloudDesktopAccess(method: string, path: string): boolean {
  return isCloudDesktopJoin(method, path)
    || (method === CLOUD_DESKTOP_CONTROL_ROUTE.method && CLOUD_DESKTOP_CONTROL_ROUTE.path.test(path));
}

/** Pairing a phone grants the ordinary companion surface, not a browser
 * session with every credential inside the cloud desktop, nor a shell. The
 * computer owner enables each capability per device, off by default. */
export function capabilityRefusal(
  method: string,
  path: string,
  device: { cloudDesktopAccess?: boolean; terminalAccess?: boolean } | null,
): string | null {
  if (isCloudDesktopAccess(method, path) && !device?.cloudDesktopAccess) {
    return "cloud desktop access is off for this device — enable it in Atomic → Settings → Remote access";
  }
  if (isTerminalAccess(method, path) && !device?.terminalAccess) {
    return "terminal access is off for this device — enable it in Atomic → Settings → Remote access";
  }
  return null;
}

/** Every request the iOS app makes, and nothing else.
 *
 * Ids are `[\w-]+`, matching the harness's own route patterns. The paths
 * arrive undecoded and are anchored at both ends, so an encoded traversal
 * fails to match and is denied rather than forwarded — the failure mode of
 * a strict pattern is a closed door, which is the one to have. */
const ALLOWED: ReadonlyArray<{ method: string; path: RegExp }> = [
  // configured-or-not booleans. The write side is refused below: reading
  // which providers are set up is not reading their keys.
  { method: "GET", path: /^\/api\/config$/ },
  { method: "GET", path: /^\/api\/events$/ },
  { method: "GET", path: /^\/api\/instances$/ },
  // "Sign in with Meta" for Muse Code on the computer: its own device-code
  // sign-in, so the phone only shows Meta's page and code. Muse Code only:
  // no other engine's sign-in, and no sign-out, is reachable from a phone.
  { method: "POST", path: /^\/api\/instances\/museCode\/auth\/(?:start|cancel)$/ },
  { method: "GET", path: /^\/api\/instances\/museCode\/auth\/status$/ },
  { method: "GET", path: /^\/api\/team-map$/ },
  // Sidecar-owned, authenticated endpoint metadata. The proxy terminates it
  // locally; it never becomes a newly exposed harness route.
  { method: "GET", path: /^\/api\/companion\/endpoints$/ },

  // the fleet, and making a bot
  { method: "GET", path: /^\/api\/bots$/ },
  { method: "POST", path: /^\/api\/bots$/ },
  // One narrow, atomic organizer write. This can only file visible bots;
  // unlike the desktop's broad PATCH it cannot alter execution policy.
  { method: "POST", path: /^\/api\/sidebar-sections$/ },
  // Pinned-row reorder: hands the viewer's own pin stamps back out in a new
  // order (server/pin-order.ts); it cannot pin, unpin or reach hidden bots.
  { method: "PUT", path: /^\/api\/pins\/order$/ },
  // Pin or unpin one bot or room; the proxy refuses any other field.
  PIN_ONLY_ROUTE,
  { method: "POST", path: /^\/api\/bots\/[\w-]+\/messages$/ },
  { method: "PATCH", path: /^\/api\/bots\/[\w-]+\/cards\/[\w-]+$/ },
  { method: "POST", path: /^\/api\/bots\/[\w-]+\/respond$/ },
  { method: "POST", path: /^\/api\/bots\/[\w-]+\/interrupt$/ },
  { method: "DELETE", path: /^\/api\/bots\/[\w-]+\/queue\/[\w-]+$/ },
  // Steer a queued message into the running turn (the desktop Steer button over a paired connection).
  { method: "POST", path: /^\/api\/bots\/[\w-]+\/queue\/[\w-]+\/steer$/ },
  { method: "POST", path: /^\/api\/bots\/[\w-]+\/read$/ },
  { method: "POST", path: /^\/api\/bots\/[\w-]+\/always-allow$/ },
  { method: "POST", path: /^\/api\/bots\/[\w-]+\/messages\/[\w-]+\/edit$/ },
  // A credential value crosses this one route only as an HPKE envelope. The
  // server binds it to the authenticated device and exact pending card before
  // Electron opens it into the OS-encrypted credential store.
  { method: "POST", path: /^\/api\/bots\/[\w-]+\/secret-cards\/[\w-]+\/provide$/ },
  { method: "POST", path: /^\/api\/bots\/[\w-]+\/active-branch$/ },
  { method: "POST", path: /^\/api\/bots\/[\w-]+\/compact$/ },
  { method: "POST", path: /^\/api\/bots\/[\w-]+\/tasks$/ },
  { method: "POST", path: /^\/api\/bots\/[\w-]+\/tasks\/[\w-]+$/ },
  { method: "PATCH", path: /^\/api\/bots\/[\w-]+\/tasks\/[\w-]+$/ },
  { method: "DELETE", path: /^\/api\/bots\/[\w-]+\/tasks\/[\w-]+$/ },
  { method: "POST", path: /^\/api\/bots\/[\w-]+\/tasks\/[\w-]+\/opened$/ },
  { method: "POST", path: /^\/api\/bots\/[\w-]+\/tasks\/[\w-]+\/review$/ },
  // Read-only summary: who the bot is, what it does and won't do, and its
  // recent activity. No settings, no transcript — read on open and on
  // pull-to-refresh.
  { method: "GET", path: /^\/api\/bots\/[\w-]+\/overview$/ },
  // Paired-safe profile subset. The harness route itself rejects fields
  // outside identity, standing instructions (soul, byte-capped), avatar,
  // notifications, and voice preferences.
  { method: "PATCH", path: /^\/api\/bots\/[\w-]+\/profile$/ },
  // Full model selection, but no other bot settings. The harness validates
  // the live catalog and refuses changes while the bot is working.
  { method: "PATCH", path: /^\/api\/bots\/[\w-]+\/model$/ },
  // The class menu (what each class would run this bot on) and the classes'
  // grading; the choice itself goes through the task PATCH above.
  { method: "GET", path: /^\/api\/bots\/[\w-]+\/model-classes$/ },
  { method: "GET", path: /^\/api\/model-levels$/ },
  // Work modes (Ask, Auto edits, God Mode, Plan). The harness answers only an
  // Administrator's paired device (pairedModeAuthority): a phone this sidecar
  // relays, named by its device header and the private relay capability, or
  // a server session with the admin scope. Every mode above Ask confirms a
  // one-time nonce, so the gateway only opens the door.
  { method: "GET", path: /^\/api\/bots\/[\w-]+\/work-mode$/ },
  { method: "POST", path: /^\/api\/bots\/[\w-]+\/work-mode$/ },
  { method: "GET", path: /^\/api\/work-modes$/ },
  { method: "PUT", path: /^\/api\/work-modes$/ },
  // "Make this the main chat", from iPhone builds that open a bot on its
  // main chat rather than the conversation used most recently.
  { method: "PATCH", path: /^\/api\/bots\/[\w-]+\/main-thread$/ },
  // The pay-per-use notice: read the open episode, then stop spending (pause)
  // or switch to free local models. Neither choice can start new spending.
  { method: "GET", path: /^\/api\/engine-tiers$/ },
  { method: "POST", path: /^\/api\/engine-tiers\/pay-per-use\/(?:pause|local)$/ },
  // "Allow free models" from the phone's class menu. Free models never add
  // spending.
  { method: "PUT", path: /^\/api\/engine-tiers\/include-free$/ },
  { method: "POST", path: /^\/api\/bots\/[\w-]+\/avatar\/generate$/ },
  // Full cloud desktop access. The route is narrow and the proxy applies a
  // second, per-device capability check before it reaches the harness.
  CLOUD_DESKTOP_JOIN_ROUTE,

  CLOUD_DESKTOP_CONTROL_ROUTE,
  // A shell on a bot's computer. Same shape as the cloud desktop: narrow
  // routes here, then the proxy's per-device terminal capability check.
  ...TERMINAL_ROUTES,
  // rooms — making one, and talking in one
  { method: "POST", path: /^\/api\/groups$/ },
  { method: "POST", path: /^\/api\/groups\/[\w-]+\/messages$/ },
  { method: "POST", path: /^\/api\/groups\/[\w-]+\/interrupt$/ },
  { method: "DELETE", path: /^\/api\/groups\/[\w-]+\/queue\/[\w-]+$/ },
  { method: "POST", path: /^\/api\/groups\/[\w-]+\/queue\/[\w-]+\/steer$/ },
  { method: "POST", path: /^\/api\/groups\/[\w-]+\/read$/ },
  { method: "POST", path: /^\/api\/groups\/[\w-]+\/tasks$/ },
  { method: "POST", path: /^\/api\/groups\/[\w-]+\/tasks\/[\w-]+$/ },
  { method: "PATCH", path: /^\/api\/groups\/[\w-]+\/tasks\/[\w-]+$/ },
  { method: "DELETE", path: /^\/api\/groups\/[\w-]+\/tasks\/[\w-]+$/ },

  // a transcript, its images, and answering an approval
  { method: "GET", path: /^\/api\/threads\/[\w-]+\/messages$/ },
  { method: "GET", path: /^\/api\/threads\/[\w-]+\/messages\/[\w-]+\/image$/ },
  MESSAGE_FILE_ROUTE,
  { method: "POST", path: /^\/api\/threads\/[\w-]+\/messages\/[\w-]+\/reactions$/ },
  { method: "GET", path: /^\/api\/threads\/[\w-]+\/export$/ },
  { method: "POST", path: /^\/api\/threads\/[\w-]+\/respond$/ },
  { method: "GET", path: /^\/api\/search$/ },

  // Team Rooms and Channels through the paired computer
  // (docs/chibitek/team-room-plan.md, Section 8): read, reply, keep the read
  // position, make a room or channel, invite links, join from a link, add or
  // remove bots, remove people, leave or close, save to Nexus. The computer's
  // Chibitek sign-in does every one of these and the server checks who may.
  // A bot's share settings stay on the computer, like the rest of a bot's
  // settings; approvals are the bot's own cards, answered through /respond.
  { method: "GET", path: /^\/api\/team-rooms$/ },
  { method: "POST", path: /^\/api\/team-rooms$/ },
  { method: "POST", path: /^\/api\/team-rooms\/join(?:\/preview)?$/ },
  { method: "DELETE", path: /^\/api\/team-rooms\/(?:invites|bots)\/[0-9a-f-]{36}$/ },
  { method: "GET", path: /^\/api\/team-rooms\/[0-9a-f-]{36}$/ },
  { method: "POST", path: /^\/api\/team-rooms\/[0-9a-f-]{36}\/(?:messages|read|archive|leave|invites|bots|save-to-nexus)$/ },
  { method: "GET", path: /^\/api\/team-rooms\/[0-9a-f-]{36}\/invites$/ },
  { method: "GET", path: /^\/api\/team-rooms\/[0-9a-f-]{36}\/files\/[0-9a-f-]{36}$/ },
  { method: "DELETE", path: /^\/api\/team-rooms\/[0-9a-f-]{36}\/members\/[0-9a-f-]{36}$/ },

  // App-owned profile images. Upload is image-only and capped at 10 MB by
  // the harness; GET is a single bare generated filename, never a path.
  { method: "POST", path: /^\/api\/attachments$/ },
  { method: "GET", path: /^\/api\/attachments\/[\w-]+\.(?:png|jpe?g|gif|webp)$/i },
  // Share-sheet documents are raw, capped at 25 MiB, and stored under a
  // generated filename by the harness. The display name stays in the query;
  // only this exact upload route crosses the companion boundary.
  { method: "POST", path: /^\/api\/files$/ },

  // Renderer-neutral voice operations. These routes never expose or mutate
  // the workspace ElevenLabs key; the client receives labels or audio only.
  { method: "GET", path: /^\/api\/tts\/voices$/ },
  { method: "POST", path: /^\/api\/tts\/prepare$/ },
  { method: "POST", path: /^\/api\/tts\/speak$/ },

  // Full-duplex two-way voice (Gemini Live Duplex 1) for paired iOS/remote
  // clients. The server keeps GEMINI_API_KEY private and mints only
  // interaction-scoped ephemeral auth tokens with store:false.
  { method: "GET", path: /^\/api\/gemini-live\/status$/ },
  { method: "POST", path: /^\/api\/gemini-live\/session$/ },
  { method: "POST", path: /^\/api\/gemini-live\/session\/revoke$/ },
  { method: "POST", path: /^\/api\/gemini-live\/delegate$/ },
  { method: "GET", path: /^\/api\/gemini-live\/delegations\/[\w-]+$/ },
  { method: "POST", path: /^\/api\/gemini-live\/control$/ },

  // Routines create ordinary tasks using an existing agent configuration.
  // Webhook management remains explicitly denied below.
  { method: "GET", path: /^\/api\/routines$/ },
  { method: "POST", path: /^\/api\/routines$/ },
  { method: "PATCH", path: /^\/api\/routines\/[\w-]+$/ },
  { method: "DELETE", path: /^\/api\/routines\/[\w-]+$/ },
  { method: "POST", path: /^\/api\/routines\/[\w-]+\/run$/ },
  { method: "POST", path: /^\/api\/routine-runs\/[\w-]+\/(?:cancel|seen)$/ },

  // A remote client may decline or retry a credential request, but never
  // claim that it stored a host credential. Saving and `provided` stay local
  // to the host's OS-backed credential store.
  { method: "POST", path: /^\/api\/bots\/[\w-]+\/secret-cards\/[\w-]+\/(?:resume|dismiss)$/ },

  // PAW (Personal AI Workspace, docs/chibitek/paw.md) on the phone
  // (ios/Sources/CompanionCore/Paw.swift): read its status and About me, set
  // it up, edit About me, suggest a change to a shared file (filed for review,
  // never written straight to the company layer) and sync. Opening the folder
  // in the file manager stays on the computer.
  { method: "GET", path: /^\/api\/paw$/ },
  { method: "PUT", path: /^\/api\/paw\/(?:interview|about-me)$/ },
  { method: "POST", path: /^\/api\/paw\/interview\/(?:plan|commit)$/ },
  { method: "GET", path: /^\/api\/paw\/suggestable$/ },
  { method: "POST", path: /^\/api\/paw\/(?:suggestions|sync)$/ },

  // The default Chibitek MCP servers (Mochii, Nexus): names, public URLs and
  // on/off only. The full server list stays on the computer, since a local
  // server's arguments can carry anything.
  { method: "GET", path: /^\/api\/mcp\/defaults$/ },
  // The Nexus memory-import offer the computer decides on (sign-in check
  // included): what to show, and the person's answer. Nothing else under
  // /api/nexus-memory is reachable from a phone.
  { method: "GET", path: /^\/api\/nexus-memory\/import-offer$/ },
  { method: "POST", path: /^\/api\/nexus-memory\/import-offer$/ },
  // Linking a repo to the conversation from the phone (server/routes/repos.ts).
  // Discover lists the git folders one level under ~/repos, GitHub lists what
  // the signed-in CLI can reach; link and clone register and attach one to a
  // thread, validated on the computer. The full GET /api/repos listing stays
  // off the proxy (companion/test/ios-routes.test.ts names why).
  { method: "GET", path: /^\/api\/repos\/discover$/ },
  { method: "GET", path: /^\/api\/repos\/github$/ },
  { method: "POST", path: /^\/api\/repos\/github\/clone$/ },
  { method: "PATCH", path: /^\/api\/repos\/threads\/[\w-]+$/ },
  { method: "POST", path: /^\/api\/repos\/threads\/[\w-]+\/link$/ },
  // Phone-safe settings projections; raw MCP definitions and /api/config writes stay denied.
  { method: "GET", path: /^\/api\/marketplace\/catalog$/ },
  { method: "PATCH", path: /^\/api\/marketplace\/preferences$/ },
  { method: "PATCH", path: /^\/api\/marketplace\/servers\/[\w-]+$/ },
  // A marketplace connect card. The harness adds only Atomic's featured,
  // vendor-run servers, threat-scans them and saves them switched off.
  { method: "POST", path: /^\/api\/mcp\/registry\/add$/ },
  // Linked Chibis (server/linked-chibis.ts): a paired desktop that takes
  // tasks from this one says hello, long-polls its next task and answers it.
  // The harness binds all three to the device id this companion verified.
  { method: "POST", path: /^\/api\/mesh\/worker\/hello$/ },
  { method: "GET", path: /^\/api\/mesh\/worker\/next$/ },
  { method: "POST", path: /^\/api\/mesh\/worker\/result$/ },
];

/** Route families worth naming in the refusal.
 *
 * Everything not allowed is denied either way; this only decides whether the
 * person gets a sentence or a 404. These are the ones someone might
 * reasonably expect to work from the phone, where "no route" would read as a
 * bug in the companion rather than a decision about where host configuration
 * happens. Order matters only in that the first match wins. */
const EXPLAINED: ReadonlyArray<{ path: RegExp; error: string }> = [
  {
    path: /^\/api\/(companion|devices)(\/|$)/,
    // Losing the phone must not mean losing the ability to lock it out.
    error: "Remote access settings are managed on the host computer",
  },
  { path: /^\/api\/config$/, error: "API keys can only be changed on your computer" },
  { path: /^\/api\/local-computer(\/|$)/, error: "the Local VM is set up on your computer" },
  {
    // Creating one exposes an endpoint to the internet, and rotating a
    // secret breaks whatever was sending to it. Neither belongs on a device
    // that lives in a pocket.
    path: /^\/api\/webhooks(\/|$)/,
    error: "webhooks are set up on your computer",
  },
  {
    path: /^\/api\/routines(\/|$)/,
    error: "this routine operation is only available on your computer",
  },
  { path: /^\/api\/teams(\/|$)/, error: "teams are imported and exported on your computer" },
];

/** Why this request may not go through, or null when it may.
 *
 * Default deny: the answer for anything not on the list is "no route", which
 * is what keeps a stolen token from mapping the API. An allowlist rather than
 * a blocklist is the property this whole module exists for, and the one that
 * quietly stopped being true once before. */
export function denyReason({ path, method, authenticated }: RouteRequest): Denial | null {
  // Pairing is the one thing a device does before it has a credential.
  if (method === "POST" && path === "/api/pair") return null;
  // Liveness is the other: it exists to be the first thing anyone curls when
  // pairing will not work, and behind the token check it answered 401 to
  // exactly the person it was for — which reads as "broken" rather than
  // "unpaired". It discloses nothing a port scan would not.
  if (method === "GET" && path === "/api/health") return null;

  if (!authenticated) {
    return { status: 401, error: "pair this device from Remote access settings on the host computer" };
  }

  if (ALLOWED.some((route) => route.method === method && route.path.test(path))) return null;

  const explained = EXPLAINED.find((family) => family.path.test(path));
  if (explained) return { status: 403, error: explained.error };

  // Everything else, including routes the harness really does have. Saying
  // "no route" rather than "not allowed" keeps the sidecar from enumerating
  // the API to anyone holding a stolen token — and it is what the peer-agent
  // endpoints under /api/internal/ always got, since off this machine they
  // genuinely do not exist.
  return { status: 404, error: `no route: ${method} ${path}` };
}
