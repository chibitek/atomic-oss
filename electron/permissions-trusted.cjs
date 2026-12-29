"use strict";

// Settings > Permissions grants over the private Electron -> embedded server
// utilityProcess port (server/permission-settings-store.ts). A change that
// lets bots do more without asking (an Allow rule, This computer set to
// Always allow, removing an Ask or Block rule) is a grant like Full access or
// GOD MODE: the renderer draws model output, so a script injected there could
// call this bridge, but it cannot click this main-process dialog. Tightening
// changes never come here; they are ordinary Administrator HTTP requests.
// The server validates the whole document again and saves it in one atomic
// write, so a lost reply can at worst leave the confirmed change in place.

const { randomUUID } = require("node:crypto");

const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** The renderer matches this marker to stay quiet (src/lib/elevation-cancelled.ts). */
const CANCELLED = "Cancelled. Nothing was changed. [elevation-cancelled]";
const CONFIRM = 0;
const CANCEL = 1;
const MAX_BYTES = 200_000;
const LOCAL_LABEL = { always: "Always allow", ask: "Ask every time", never: "Never allow", "approval-level": "Use each bot's approval level" };

function plainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Rule text is renderer-supplied: show it as one short quoted line only. */
function displayLine(text) {
  if (typeof text !== "string") return "";
  const printable = Array.from(text, (char) => {
    const code = char.codePointAt(0);
    return code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029 || char === '"' ? " " : char;
  }).join("");
  return printable.replace(/ +/g, " ").trim().slice(0, 80);
}

/** The settings document as far as this process needs to trust it: an
 * object of bounded size. The server parses it fully. */
function checkSettings(settings) {
  if (!plainObject(settings)) throw new Error("invalid permissions");
  if (JSON.stringify(settings).length > MAX_BYTES) throw new Error("permissions are too large");
  return settings;
}

function permissionsDialog(settings) {
  const rules = Array.isArray(settings.rules) ? settings.rules : [];
  const allows = rules
    .filter((rule) => plainObject(rule) && rule.decision === "allow" && rule.enabled !== false)
    .map((rule) => displayLine(rule.description))
    .filter(Boolean);
  const lines = allows.slice(0, 6).map((line) => '  \u2022 "' + line + '"');
  if (allows.length > 6) lines.push("  \u2022 and " + (allows.length - 6) + " more");
  const local = LOCAL_LABEL[settings.localExecution] ?? LOCAL_LABEL["approval-level"];
  return {
    type: "warning",
    message: "Let bots do more without asking you?",
    detail: [
      "This change to Settings > Permissions lets bots run some actions without asking you first.",
      allows.length ? "Allow rules after this change:\n" + lines.join("\n") : "No Allow rules after this change.",
      "Open files and run tasks on this computer: " + local + ".",
      "Only continue if you just made this change yourself in Atomic. If you did not, choose Cancel.",
    ].join("\n\n"),
    buttons: ["Allow this change", "Cancel"],
    defaultId: CANCEL,
    cancelId: CANCEL,
  };
}

/** One request, answered by the matching permissions-set-result from the
 * same process. The listener is the request's own and leaves with it. */
function requestFromServer(proc, settings, { randomId = randomUUID, timeoutMs = 10_000 } = {}) {
  if (!proc || typeof proc.postMessage !== "function" || typeof proc.on !== "function") {
    return Promise.reject(new Error("The embedded bot server is unavailable"));
  }
  const requestId = randomId();
  if (typeof requestId !== "string" || !REQUEST_ID.test(requestId)) return Promise.reject(new Error("invalid permissions request id"));
  return new Promise((resolve, reject) => {
    let timer = null;
    const done = (action) => {
      clearTimeout(timer);
      proc.removeListener?.("message", onMessage);
      proc.removeListener?.("exit", onExit);
      action();
    };
    function onMessage(raw) {
      const message = raw?.data ?? raw;
      if (!plainObject(message) || message.type !== "permissions-set-result" || message.requestId !== requestId) return;
      if (message.ok === true && plainObject(message.settings)) done(() => resolve(message.settings));
      else done(() => reject(new Error((typeof message.error === "string" && message.error.trim() ? message.error.trim() : "Permissions could not be saved").slice(0, 300))));
    }
    function onExit() {
      done(() => reject(new Error("The embedded bot server stopped before saving permissions")));
    }
    proc.on("message", onMessage);
    proc.once?.("exit", onExit);
    timer = setTimeout(() => done(() => reject(new Error("The embedded bot server did not answer the permissions request"))), timeoutMs);
    timer.unref?.();
    try {
      proc.postMessage({ type: "permissions-set", requestId, settings });
    } catch (error) {
      done(() => reject(error instanceof Error ? error : new Error(String(error))));
    }
  });
}

/** The approvals:set-permissions handler: confirm natively, then send. */
async function setPermissions({ settings, packaged, proc, showMessageBox, randomId, timeoutMs }) {
  // Development uses a separately launched server, outside this trust path.
  // Never degrade this grant to loopback HTTP.
  if (!packaged) throw new Error("Letting bots do more without asking needs the installed Atomic desktop app");
  const checked = checkSettings(settings);
  const { response } = await showMessageBox(permissionsDialog(checked));
  if (response !== CONFIRM) throw new Error(CANCELLED);
  // Read the process after the dialog: the server may restart while it is open.
  return requestFromServer(proc(), checked, { randomId, timeoutMs });
}

module.exports = { permissionsDialog, requestFromServer, setPermissions, displayLine };
