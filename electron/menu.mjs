// The application menu. It exists for two reasons: the Server submenu,
// where the user switches between the local server and paired remote ones,
// and the macOS Settings… item (Electron has no role for it, so it is
// built explicitly). The View menu is explicit too: the builtin zoom roles
// zoom the whole webContents, but these items notify the renderer, which
// scales only the Settings dialog while it is open (src/lib/zoom.ts).
// Everything else is Electron's standard roles so macOS keeps Edit/Window
// and Windows/Linux get the same items under a visible bar.
import { Menu, app } from "electron";

/**
 * @param {object} input
 * @param {{ id: string, name: string, origin: string }[]} input.environments
 * @param {string} input.activeId  "local" or an environment id
 * @param {(id: string) => void} input.onSwitch
 * @param {() => void} input.onAddFromClipboard
 * @param {() => void} input.onConnect
 * @param {(id: string) => void} input.onForget
 * @param {() => void} input.onOpenSettings
 * @param {() => void} input.onOrganizationSignIn
 * @param {(kind: "bug" | "idea") => void} [input.onSendFeedback]
 * @param {(direction: "in" | "out" | "reset") => void} [input.onZoom]
 */
export function buildApplicationMenu({ environments, activeId, onSwitch, onAddFromClipboard, onConnect, onForget, onOpenSettings, onOrganizationSignIn, onSendFeedback, onZoom, companion, usingCompanion, onCompanion }) {
  const isMac = process.platform === "darwin";
  const active = usingCompanion ? null : environments.find((e) => e.id === activeId) ?? null;
  const server = {
    label: "Server",
    submenu: [
      { id: "workspace-local", label: "Local (this computer)", type: "radio", checked: !usingCompanion && !active, click: () => onSwitch("local") },
      ...(companion ? [{ id: "workspace-companion", label: companion.serverName, type: "radio", checked: Boolean(usingCompanion), click: () => onCompanion?.() }] : []),
      ...environments.map((e) => ({
        label: `${e.name} — ${new URL(e.origin).host}`,
        type: "radio",
        checked: !usingCompanion && e.id === activeId,
        click: () => onSwitch(e.id),
      })),
      { type: "separator" },
      { id: "organization-sign-in", label: "Sign in with organisation…", click: onOrganizationSignIn },
      { label: "Connect hosted workspace…", click: onConnect },
      { label: "Add Server from Copied Pairing Link…", click: () => onAddFromClipboard() },
      {
        label: active ? `Forget “${active.name}”` : "Forget Server",
        enabled: Boolean(active),
        click: () => active && onForget(active.id),
      },
    ],
  };
  const template = [
    ...(isMac ? [{ label: app.name, submenu: [{ role: "about" }, { label: "Settings…", accelerator: "CmdOrCtrl+,", click: () => onOpenSettings() }, { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, { role: "quit" }] }] : []),
    { role: "fileMenu" },
    { role: "editMenu" },
    server,
    // Not the viewMenu role: its zoom roles zoom the whole webContents.
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { label: "Reset Zoom", accelerator: "CmdOrCtrl+0", click: () => onZoom?.("reset") },
        { label: "Zoom In", accelerator: "CmdOrCtrl+Plus", click: () => onZoom?.("in") },
        { label: "Zoom Out", accelerator: "CmdOrCtrl+-", click: () => onZoom?.("out") },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
    // Help: in-app feedback to Chibitek (Stiki -> Mochii Feedback). The
    // renderer opens the form; the native menu is English, like the rest.
    ...(onSendFeedback ? [{
      role: "help",
      submenu: [
        { id: "send-feedback", label: "Send Feedback…", click: () => onSendFeedback("idea") },
        { id: "report-bug", label: "Report a Bug…", click: () => onSendFeedback("bug") },
      ],
    }] : []),
  ];
  return Menu.buildFromTemplate(template);
}
