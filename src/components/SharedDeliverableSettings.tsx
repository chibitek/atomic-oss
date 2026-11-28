import { useEffect, useRef, useState } from "react";
import { api } from "@/state/store";
import { t } from "@/lib/i18n";
import { Card } from "./SettingsPrimitives";

export function SharedDeliverableSettings() {
  const [value, setValue] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  useEffect(() => {
    let active = true;
    void api<{ roots: string[] }>("/api/shared-deliverables").then(result => {
      if (active) setValue(result.roots.join("\n"));
    }, () => { /* This owner-only control is absent for other viewers. */ });
    return () => { active = false; };
  }, []);
  if (value === null) return null;
  const save = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError("");
    setStatus("");
    try {
      const result = await api<{ roots: string[] }>("/api/shared-deliverables", {
        method: "PUT", body: JSON.stringify({ roots: value.split("\n").map(path => path.trim()).filter(Boolean) }),
      });
      setValue(result.roots.join("\n"));
      setStatus(t("settings.deliverables.saved"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("settings.deliverables.error"));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };
  return <Card title={t("settings.deliverables.title")} subtitle={t("settings.deliverables.help")}>
    <label htmlFor="shared-deliverable-roots" className="block text-[13px] font-medium text-ink">{t("settings.deliverables.label")}</label>
    <textarea id="shared-deliverable-roots" rows={3} value={value} disabled={saving}
      aria-describedby="shared-deliverable-help shared-deliverable-error" aria-invalid={Boolean(error)}
      onChange={event => { setValue(event.target.value); setError(""); setStatus(""); }}
      className="mt-2 w-full rounded-lg border border-hairline bg-inset px-3 py-2 text-[14px] text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent" />
    <p id="shared-deliverable-help" className="mt-2 text-[12px] text-ink-secondary">{t("settings.deliverables.hint")}</p>
    <button type="button" disabled={saving} onClick={() => void save()}
      className="mt-3 min-h-10 rounded-lg bg-accent px-3 py-2 text-[13px] font-medium text-white disabled:opacity-50">
      {t(saving ? "settings.deliverables.saving" : "settings.deliverables.save")}
    </button>
    <p id="shared-deliverable-error" role="alert" className="mt-2 text-[12px] text-danger">{error}</p>
    <p role="status" className="text-[12px] text-ink-secondary">{status}</p>
  </Card>;
}
