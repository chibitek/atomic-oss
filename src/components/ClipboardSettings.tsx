import { useEffect, useState } from "react";
import type { ClipboardSettings as Preferences } from "../../shared/clipboard-settings";
import { Card } from "./SettingsPrimitives";

export function ClipboardSettings() {
  const bridge = window.ogb?.clipboardSettings;
  const [settings, setSettings] = useState<Preferences | null>(null);
  const [excluded, setExcluded] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let active = true;
    void bridge?.get().then(value => {
      if (active) { setSettings(value); setExcluded(value.excludedApps.join(", ")); }
    }).catch(() => { if (active) setMessage("Clipboard history is unavailable. It requires the Mac or Windows desktop app and an unlocked operating-system keychain."); });
    return () => { active = false; };
  }, [bridge]);
  const field = "rounded-lg border border-hairline bg-inset px-3 py-2 text-ink";
  return <Card title="Clipboard" subtitle="Private clipboard history on this Mac or Windows PC. Open the picker with Command+Shift+V on Mac or Control+Shift+V on Windows.">
    {!bridge && <p>Clipboard settings are available in the Mac and Windows desktop apps.</p>}
    {message && <p role="status" className="mb-3 text-sm">{message}</p>}
    {settings && <form className="flex flex-col gap-4" onSubmit={async event => {
      event.preventDefault(); setSaving(true); setMessage("");
      try {
        const value = await bridge!.save({ ...settings, excludedApps: excluded.split(",").map(value => value.trim()).filter(Boolean) });
        setSettings(value); setExcluded(value.excludedApps.join(", ")); setMessage("Clipboard settings saved.");
      } catch { setMessage("Settings could not be saved. Your edits are kept; try again."); }
      finally { setSaving(false); }
    }}>
      <fieldset disabled={saving} className="flex flex-col gap-4">
        <label className="flex items-center gap-2"><input type="checkbox" checked={!settings.paused} onChange={event => setSettings({ ...settings, paused: !event.target.checked })} />Capture clipboard history</label>
        <label className="flex flex-col gap-1">Keep unpinned clips for (days)<input className={field} type="number" required min={1} max={365} value={settings.retentionDays} onChange={event => setSettings({ ...settings, retentionDays: Number(event.target.value) })} /></label>
        <label className="flex flex-col gap-1">Storage limit (MB)<input className={field} type="number" required min={1} max={512} value={Math.round(settings.maxBytes / 1048576)} onChange={event => setSettings({ ...settings, maxBytes: Number(event.target.value) * 1048576 })} /></label>
        <label className="flex flex-col gap-1">Excluded apps<input className={field} value={excluded} onChange={event => setExcluded(event.target.value)} aria-describedby="clipboard-excluded-help" /></label>
        <p id="clipboard-excluded-help" className="text-sm text-ink-secondary">Comma-separated Mac bundle identifiers or Windows process names. Password managers and protected copies are always excluded.</p>
        <p className="text-sm text-ink-secondary">Pinned clips stay until you delete them. Reducing retention or the storage limit removes older unpinned clips when you save. Nexus sync and bot access remain off.</p>
        <button type="submit" className="ui-button self-start">{saving ? "Saving…" : "Save settings"}</button>
      </fieldset>
    </form>}
  </Card>;
}
