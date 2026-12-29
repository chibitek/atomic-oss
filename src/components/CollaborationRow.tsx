import { useState } from "react";
import { api, useStore, type ConfigStatus } from "@/state/store";
import { SettingRow, Switch } from "./SettingsPrimitives";

export function CollaborationRow() {
  const { state, dispatch } = useStore();
  const enabled = state.config?.features?.allBotCollaboration === true;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const toggle = async () => {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const config: ConfigStatus = await api("/api/config", {
        method: "PATCH",
        body: JSON.stringify({ features: { allBotCollaboration: !enabled } }),
      });
      dispatch({ type: "configStatus", config });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save collaboration settings");
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingRow
      title={"Allow all bots to collaborate"}
      subtitle={"On by default: bots hand work to each other within their existing access and privacy boundaries, and Chibi sees all of it. When off, bots coordinate only through Chibi. Chibi stays in charge either way."}
      message={error ? <p role="alert" className="text-danger">{error}</p> : null}
    >
      <Switch
        checked={enabled}
        aria-label={"Allow all bots to collaborate"}
        disabled={saving}
        onClick={() => void toggle()}
        className="disabled:cursor-wait disabled:opacity-50"
      />
    </SettingRow>
  );
}

