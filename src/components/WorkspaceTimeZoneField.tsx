import { useEffect, useMemo, useState } from "react";
import { api, useStore, type ConfigStatus } from "@/state/store";
import { Card } from "./SettingsPrimitives";

/** Every zone this browser's Intl knows, with the saved one kept even if it does not. */
function zoneOptions(saved: string): string[] {
  const supported = (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  return saved && !supported.includes(saved) ? [saved, ...supported] : supported;
}

export function WorkspaceTimeZoneField() {
  const { state, dispatch } = useStore();
  const status = state.config?.timeZone;
  const [zone, setZone] = useState(status?.saved ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { setZone(status?.saved ?? ""); }, [status?.saved]);
  const options = useMemo(() => zoneOptions(status?.saved ?? ""), [status?.saved]);
  if (!status) return null;
  const save = async (next: string) => {
    setZone(next);
    setSaving(true);
    setError("");
    try {
      const config: ConfigStatus = await api("/api/config", { method: "PUT", body: JSON.stringify({ timeZone: next }) });
      dispatch({ type: "configStatus", config });
    } catch {
      setZone(status.saved);
      setError("Couldn't save the time zone. Try again.");
    } finally { setSaving(false); }
  };
  return <Card title="Workspace time zone" subtitle="Daily and weekday routines run at this zone's clock, and the monthly spend limit resets at its midnight.">
    <select aria-label="Workspace time zone" value={zone} disabled={saving} onChange={(event) => void save(event.target.value)}
      className="w-full rounded-lg border border-hairline/40 bg-inset px-3 py-2 text-ink">
      <option value="">This computer's zone ({status.host})</option>
      {options.map((name) => <option key={name} value={name}>{name.replaceAll("_", " ")}</option>)}
    </select>
    {error && <p role="alert">{error}</p>}
  </Card>;
}
