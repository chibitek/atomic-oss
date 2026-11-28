// Saved servers ("environments") for the desktop app, pure and testable.
//
// Local is the server this app spawns; a remote environment is a server the
// user paired with. The app switches by loading that server's own UI, so an
// environment is just {id, name, origin}. The session credential is the
// HttpOnly cookie the /pair page set for that origin, held by Chromium's
// cookie jar, never by this file.
const LOCAL_ID = "local";
const MAX_NAME = 60;

/** `https://host[:port]` — a bare origin, no path, no credentials. */
function normalizeOrigin(input) {
  if (typeof input !== "string") return null;
  let url;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  return url.origin;
}

/** Turn what the server printed — `https://host/pair#code=XXXX-XXXX-XXXX`,
 * or just an origin — into where to go. The code stays in the hash, so the
 * page consumes it and it never reaches a server log. */
function parsePairingLink(input) {
  const origin = normalizeOrigin(input);
  if (!origin) return null;
  let url;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  // A code travels in the hash only: a query string reaches server logs.
  if (url.searchParams.has("code")) return null;
  const code = /(?:^|[#&])code=([^&]+)/.exec(url.hash)?.[1] ?? null;
  const isPairPage = url.pathname === "/pair" || url.pathname === "/pair/";
  if (code && !isPairPage) return null; // a code belongs on /pair; anything else is not a pairing link
  try {
    return { origin, code: code ? decodeURIComponent(code) : null, url: code ? `${origin}/pair#code=${code}` : origin };
  } catch {
    return null;
  }
}

/** The desktop connection form accepts a hostname, HTTPS address or pairing
 * link. Keep codes out of queries/history and refuse unrelated URL paths. */
function parseHostedWorkspaceLink(input) {
  if (typeof input !== "string") return null;
  const text = input.trim();
  if (!text || /[\s\\]/.test(text)) return null;
  try {
    const url = new URL(text.includes("://") ? text : `https://${text}`);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return null;
    if (url.username || url.password || url.search || !["/", "/pair", "/pair/"].includes(url.pathname)) return null;
    if (!loopback && !url.hostname.includes(".")) return null;
    const parsed = parsePairingLink(url.href);
    if (!parsed || (url.hash && (!parsed.code || !/^[A-Z0-9-]{12,16}$/i.test(parsed.code)))) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** A saved remote computer relaunches only when it is the explicit choice.
 * `desktopClient: false` means This computer or a hosted workspace was chosen.
 * A file from before the flag still opens the remote computer when no hosted
 * workspace is selected. */
function launchUsesCompanion(state, companion) {
  if (!companion) return false;
  if (state?.desktopClient === false) return false;
  if (state?.desktopClient === true) return true;
  return !activeEnvironment(state);
}

/** Remote renderers learn only their current workspace, not the local list. */
function workspaceSummary(state, companion = null) {
  if (launchUsesCompanion(state, companion)) return { local: false, name: companion.serverName, origin: companion.endpoint };
  const active = activeEnvironment(state);
  return active ? { local: false, name: active.name, origin: active.origin } : { local: true, name: "This computer" };
}

/** Native identity must not depend on a hosted renderer's version/title. */
function workspaceWindowTitle(state, companion) {
  if (companion) return `Atomic — Connected to: ${companion.serverName} (${new URL(companion.endpoint).host})`;
  const active = activeEnvironment(state);
  return active ? `Atomic — Hosted: ${active.name} (${new URL(active.origin).host})` : "Atomic";
}

/** Renderer navigation stays in the selected workspace. Switching is a main
 * process action; a cloud page must not navigate itself onto the local bridge. */
function workspaceNavigationAllowed(url, state, localOrigin) {
  try {
    return new URL(url).origin === (activeEnvironment(state)?.origin ?? localOrigin);
  } catch {
    return false;
  }
}

/** Only the main window's main frame may request this deliberately small
 * shell surface. Being embedded in a saved server grants no host authority. */
function workspaceSenderAllowed(event, contents, state, localOrigin) {
  if (!contents || event?.sender !== contents || event?.senderFrame !== contents.mainFrame) return false;
  try {
    return workspaceNavigationAllowed(event.senderFrame.url, state, localOrigin);
  } catch {
    return false;
  }
}

function companionHost(companion) {
  try {
    return new URL(companion.endpoint).host;
  } catch {
    return undefined;
  }
}

/** Native menu choices, never renderer-supplied destinations or callbacks.
 * This computer stays its own item. A paired computer is a separate choice. */
function workspaceMenuTemplate(state, { onSwitch, onConnect, onForget, onCompanion, companion, machineName } = {}) {
  const usingCompanion = launchUsesCompanion(state, companion);
  const active = usingCompanion ? null : activeEnvironment(state);
  return [
    {
      id: "workspace-local", label: "This computer", type: "radio", checked: !usingCompanion && !active,
      sublabel: machineName && machineName !== "This computer" ? machineName : undefined,
      click: () => onSwitch(LOCAL_ID),
    },
    ...(companion ? [{
      id: "workspace-companion", label: companion.serverName, sublabel: companionHost(companion),
      type: "radio", checked: usingCompanion, click: () => onCompanion?.(),
    }] : []),
    ...state.environments.map((entry) => ({
      id: `workspace-${entry.id}`, label: entry.name, sublabel: new URL(entry.origin).host,
      type: "radio", checked: !usingCompanion && entry.id === state.activeId, click: () => onSwitch(entry.id),
    })),
    { type: "separator" },
    { id: "workspace-connect", label: "Connect hosted workspace…", click: onConnect },
    ...(active ? [{ id: "workspace-forget", label: `Forget “${active.name}”…`, click: () => onForget(active.id) }] : []),
  ];
}

function cleanName(value, fallback) {
  const name = typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, MAX_NAME) : "";
  return name || fallback;
}

function nameFromOrigin(origin) {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

/** Parse the persisted file. Unknown or damaged content yields the empty
 * state rather than an error: losing a saved list costs a re-pair, not the app. */
function parseEnvironments(raw) {
  let value;
  try {
    value = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return { environments: [], activeId: LOCAL_ID };
  }
  const list = Array.isArray(value?.environments) ? value.environments : [];
  const seen = new Set();
  const environments = [];
  for (const entry of list) {
    const origin = normalizeOrigin(entry?.origin);
    const id = typeof entry?.id === "string" && /^[\w-]{1,64}$/.test(entry.id) ? entry.id : null;
    if (!origin || !id || id === LOCAL_ID || seen.has(id) || seen.has(origin)) continue;
    seen.add(id);
    seen.add(origin);
    environments.push({ id, name: cleanName(entry?.name, nameFromOrigin(origin)), origin });
  }
  const activeId = typeof value?.activeId === "string" && environments.some((e) => e.id === value.activeId) ? value.activeId : LOCAL_ID;
  const state = { environments, activeId };
  if (value?.desktopClient === true || value?.desktopClient === false) state.desktopClient = value.desktopClient;
  return state;
}

function serializeEnvironments(state) {
  const body = { version: 1, environments: state.environments, activeId: state.activeId };
  if (state.desktopClient === true || state.desktopClient === false) body.desktopClient = state.desktopClient;
  return JSON.stringify(body, null, 2) + "\n";
}

function readEnvironmentsFile(file) {
  try {
    return parseEnvironments(require("fs").readFileSync(file, "utf8"));
  } catch {
    return { environments: [], activeId: LOCAL_ID };
  }
}

function writeEnvironmentsFile(file, state, log = () => {}) {
  const fs = require("fs");
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(require("path").dirname(file), { recursive: true });
    fs.writeFileSync(temporary, serializeEnvironments(state), { mode: 0o600 });
    fs.renameSync(temporary, file);
  } catch (error) {
    try { fs.rmSync(temporary, { force: true }); } catch {}
    log(`environments save failed: ${error?.message ?? error}`);
    throw new Error("Could not save workspace connections on this computer. Please try again.");
  }
}

function companionMenuIdentity(access) {
  return access ? { serverName: access.serverName, endpoint: access.endpoint } : null;
}

function chooseWorkspace(state, id, leavingCompanion) {
  if (id !== LOCAL_ID && !state.environments.some((entry) => entry.id === id)) return null;
  const next = withDesktopClient(withActive(state, id), false);
  if (!leavingCompanion && next.activeId === state.activeId && state.desktopClient === false) return null;
  return { state: next, relaunch: Boolean(leavingCompanion), navigate: !leavingCompanion && next.activeId !== state.activeId };
}

function chooseCompanion(state, available, inRelay) {
  if (!available || (state.desktopClient === true && inRelay)) return null;
  return { state: withDesktopClient(state, true), relaunch: !inRelay };
}

function withDesktopClient(state, selected) {
  if ((selected !== true && selected !== false) || state.desktopClient === selected) return state;
  return { ...state, desktopClient: selected };
}

/** Add or update by origin (re-pairing the same server keeps one entry). */
function withEnvironment(state, input, makeId) {
  const origin = normalizeOrigin(input?.origin);
  if (!origin) return state;
  const existing = state.environments.find((e) => e.origin === origin);
  if (existing) {
    const name = cleanName(input?.name, existing.name);
    const environments = state.environments.map((e) => (e === existing ? { ...e, name } : e));
    return { ...state, environments };
  }
  const id = makeId();
  const environments = [...state.environments, { id, name: cleanName(input?.name, nameFromOrigin(origin)), origin }];
  return { ...state, environments };
}

function withoutEnvironment(state, id) {
  const environments = state.environments.filter((e) => e.id !== id);
  return { ...state, environments, activeId: state.activeId === id ? LOCAL_ID : state.activeId };
}

function withActive(state, id) {
  if (id !== LOCAL_ID && !state.environments.some((e) => e.id === id)) return state;
  return { ...state, activeId: id };
}

function activeEnvironment(state) {
  return state.environments.find((e) => e.id === state.activeId) ?? null;
}

/** Origins the main window may navigate to: Local plus every saved server. */
function allowedOrigins(state, localOrigin) {
  return new Set([localOrigin, ...state.environments.map((e) => e.origin)]);
}

module.exports = {
  LOCAL_ID,
  activeEnvironment,
  allowedOrigins,
  launchUsesCompanion,
  normalizeOrigin,
  chooseCompanion,
  chooseWorkspace,
  companionMenuIdentity,
  parseEnvironments,
  parsePairingLink,
  readEnvironmentsFile,
  parseHostedWorkspaceLink,
  serializeEnvironments,
  withActive,
  withDesktopClient,
  withEnvironment,
  withoutEnvironment,
  writeEnvironmentsFile,
  workspaceMenuTemplate,
  workspaceNavigationAllowed,
  workspaceSenderAllowed,
  workspaceSummary,
  workspaceWindowTitle,
};
