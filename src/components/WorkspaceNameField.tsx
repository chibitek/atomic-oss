import { useEffect, useState } from "react";
import { useStore, type ConfigStatus } from "@/state/store";
import { Card } from "./SettingsPrimitives";

export { WorkspaceTimeZoneField } from "./WorkspaceTimeZoneField";

export function WorkspaceNameField() {
  const { state, dispatch } = useStore();
  const [name, setName] = useState(state.config?.workspaceName ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { setName(state.config?.workspaceName ?? ""); }, [state.config?.workspaceName]);
  const save = async () => {
    setSaving(true);
    setError("");
    try {
      const response = await fetch("/api/config", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceName: name.trim() }),
      });
      if (!response.ok) throw new Error("Couldn't save the workspace nickname. Try again.");
      const config: ConfigStatus = await response.json();
      dispatch({ type: "configStatus", config });
      setName(config.workspaceName ?? "");
    } catch {
      setError("Couldn't save the workspace nickname. Try again.");
    } finally { setSaving(false); }
  };
  return <Card title="Workspace nickname" subtitle="Shown on connected devices. Leave empty to use this computer's name.">
    <div className="flex gap-2">
      <input aria-label="Workspace nickname" maxLength={80} value={name} disabled={saving}
        onChange={(event) => setName(event.target.value)}
        className="min-w-0 flex-1 rounded-lg border border-hairline/40 bg-inset px-3 py-2 text-ink" />
      <button onClick={() => void save()} disabled={saving}>{saving ? "Saving…" : "Save"}</button>
    </div>
    {error && <p role="alert">{error}</p>}
  </Card>;
}
