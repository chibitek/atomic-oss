// Native confirmation for privilege grants requested by the renderer. The
// renderer draws model output, so a script injected there can call the
// approvals bridge. It cannot click a main-process dialog, so a grant needs a
// person. Lowering a mode or turning GOD MODE off never prompts.

import { isInstanceId } from "./workspace-credentials.mjs";

/** The renderer matches this marker to stay quiet (src/lib/elevation-cancelled.ts). */
export const ELEVATION_CANCELLED_MARKER = "[elevation-cancelled]";

export class ElevationCancelledError extends Error {
  constructor() {
    super(`Cancelled. Nothing was changed. ${ELEVATION_CANCELLED_MARKER}`);
    this.name = "ElevationCancelledError";
  }
}

const BOT_ID = /^[A-Za-z0-9_-]{1,120}$/;
const CONFIRM = 0;
const CANCEL = 1;
const SCOPE_THREAD = 0;
const SCOPE_BOT = 1;
const SCOPE_ALL_THREADS = 2;

export function isElevatedApprovalMode(mode) {
  return mode === "full" || mode === "custom";
}

function plainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** A bot name is bot-editable text: show it as one short quoted line only. */
function displayName(name) {
  if (typeof name !== "string") return "";
  const printable = Array.from(name, (char) => {
    const code = char.codePointAt(0);
    return code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029 || char === '"' ? " " : char;
  }).join("");
  return printable.replace(/ +/g, " ").trim().slice(0, 60);
}

/** Reads the bot's name from the embedded server. Any failure means "no name". */
export async function fetchBotName(fetchImpl, origin, botId) {
  const response = await fetchImpl(`${origin}/api/bots?messages=0`, { signal: AbortSignal.timeout(2_000), redirect: "error", credentials: "omit" });
  if (!response.ok) return "";
  const body = await response.json();
  const bot = Array.isArray(body?.bots) ? body.bots.find((candidate) => candidate?.id === botId) : undefined;
  return typeof bot?.name === "string" ? bot.name : "";
}

function scopeOf(options) {
  if (options.allThreads === true) return SCOPE_ALL_THREADS;
  return options.threadOnly === true ? SCOPE_THREAD : SCOPE_BOT;
}

export function godModeDialog() {
  return {
    type: "warning",
    message: "Turn on GOD MODE for this workspace?",
    detail: [
      "Every bot in this workspace will run commands, change files and use tools without asking you first.",
      "Only continue if you just turned this on yourself in Atomic. If you did not, choose Cancel.",
    ].join("\n\n"),
    buttons: ["Turn on GOD MODE", "Cancel"],
    defaultId: CANCEL,
    cancelId: CANCEL,
  };
}

export function approvalModeDialog(mode, scope, botName) {
  const name = displayName(botName);
  const who = name ? `the bot "${name}"` : "this bot";
  const where = scope === SCOPE_ALL_THREADS ? "This applies to all of this bot's threads."
    : scope === SCOPE_THREAD ? "This applies to one thread." : "This becomes the bot's default.";
  const full = mode === "full";
  return {
    type: "warning",
    message: full ? `Give ${who} Full access?` : `Switch ${who} to Custom approvals?`,
    detail: [
      full
        ? "The bot will run commands, change files and use tools without asking you first."
        : "The bot will follow the permissions in its config.toml, which can let it act without asking you first.",
      where,
      "Only continue if you just chose this yourself in Atomic. If you did not, choose Cancel.",
    ].join("\n\n"),
    buttons: [full ? "Give Full access" : "Use Custom approvals", "Cancel"],
    defaultId: CANCEL,
    cancelId: CANCEL,
  };
}

/**
 * `showMessageBox(options)` resolves to Electron's `{ response }`.
 * `lookupBotName(botId)` is optional and may fail; the dialog then names no bot.
 *
 * One click in the app can send a bot-default grant and then a grant for the
 * bot's open thread. A confirmation therefore also covers, for `reuseMs`, a
 * request for the same bot and mode with the same or a narrower scope. It
 * never covers a wider scope, another bot, another mode or GOD MODE.
 */
export function createElevationConfirm({ showMessageBox, lookupBotName, now = Date.now, reuseMs = 30_000 } = {}) {
  if (typeof showMessageBox !== "function") throw new Error("elevation confirmation dialog is unavailable");
  const confirmed = new Map();

  async function ask(options) {
    const result = await showMessageBox(options);
    if (result?.response !== CONFIRM) throw new ElevationCancelledError();
  }

  function covered(key, scope, threadId) {
    const grant = confirmed.get(key);
    if (!grant) return false;
    if (now() >= grant.until) {
      confirmed.delete(key);
      return false;
    }
    if (grant.scope !== scope) return grant.scope > scope;
    return scope !== SCOPE_THREAD || grant.threadId === threadId;
  }

  async function godMode(enabled, proceed) {
    if (enabled === true) await ask(godModeDialog());
    return proceed();
  }

  async function approvalMode(botId, mode, options, proceed) {
    const selection = options === undefined ? {} : options;
    // Malformed requests go straight to the trusted coordinator, which rejects them.
    if (!isElevatedApprovalMode(mode) || typeof botId !== "string" || !BOT_ID.test(botId) || !plainObject(selection)) {
      return proceed();
    }
    const scope = scopeOf(selection);
    const threadId = typeof selection.threadId === "string" ? selection.threadId : undefined;
    const key = `${botId}|${mode}`;
    if (!covered(key, scope, threadId)) {
      let botName = "";
      if (typeof lookupBotName === "function") {
        try { botName = await lookupBotName(botId); } catch { botName = ""; }
      }
      await ask(approvalModeDialog(mode, scope, botName));
      confirmed.set(key, { scope, threadId, until: now() + reuseMs });
    }
    return proceed();
  }

  return { godMode, approvalMode };
}

// Key writes. The same injected script could call the credential bridge and
// replace or erase a saved provider key (it cannot read one back), so every
// save or removal of a key also needs a person at a main-process dialog.
// Cancel rejects with the same marker, so the renderer shows no error.
// Every write prompts: there is no reuse window for keys.

/** What each workspace credential slot is, in the person's words. */
export const CREDENTIAL_LABELS = {
  xaiApiKey: "Grok (xAI) API key",
  boxToken: "Box token",
  opencodeGoApiKey: "OpenCode Go API key",
  ollamaCloudApiKey: "Ollama Cloud API key",
  mistralApiKey: "Mistral API key",
  anthropicApiKey: "Anthropic API key",
  openaiCompatApiKey: "OpenAI-compatible API key",
  ttsKey: "text-to-speech API key",
  fishAudioKey: "Fish Audio API key",
  openaiImageApiKey: "OpenAI image API key",
  customImageApiKey: "custom image API key",
};

export function credentialDialog(label, clearing) {
  return clearing
    ? {
        type: "warning",
        message: `Remove the saved ${label}?`,
        detail: [
          "Atomic will forget this key. Anything that uses it stops working until a key is saved again.",
          "Only continue if you just chose this yourself in Atomic. If you did not, choose Cancel.",
        ].join("\n\n"),
        buttons: ["Remove key", "Cancel"],
        defaultId: CANCEL,
        cancelId: CANCEL,
      }
    : {
        type: "question",
        message: `Save this ${label}?`,
        detail: [
          "Atomic will replace any saved key in this slot and use the new one from now on.",
          "Only continue if you just entered this key yourself in Atomic. If you did not, choose Cancel.",
        ].join("\n\n"),
        buttons: ["Save key", "Cancel"],
        defaultId: CANCEL,
        cancelId: CANCEL,
      };
}

/** `showMessageBox(options)` resolves to Electron's `{ response }`. */
export function createCredentialConfirm({ showMessageBox } = {}) {
  if (typeof showMessageBox !== "function") throw new Error("credential confirmation dialog is unavailable");

  async function ask(options) {
    const result = await showMessageBox(options);
    if (result?.response !== CONFIRM) throw new ElevationCancelledError();
  }

  /** credential:set. Malformed requests go straight through; the handler rejects them. */
  async function workspaceCredential(name, value, proceed) {
    const label = Object.hasOwn(CREDENTIAL_LABELS, name) ? CREDENTIAL_LABELS[name] : undefined;
    if (!label || typeof value !== "string") return proceed();
    await ask(credentialDialog(label, value.trim() === ""));
    return proceed();
  }

  /** instance-key:set: one provider account's key. */
  async function instanceKey(instanceId, value, proceed) {
    if (!isInstanceId(instanceId) || typeof value !== "string") return proceed();
    await ask(credentialDialog("key for this provider account", value.trim() === ""));
    return proceed();
  }

  return { workspaceCredential, instanceKey };
}
