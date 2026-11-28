// Settings → Engines and tiers → "Check answers with Jev after a model
// switch" (docs/chibitek/engine-tiers.md, "Answer checks with Jev"). Off by
// default. When on, a turn finished by an engine that silent failover moved
// it to is checked by TypeSafe's Jev; a low score reruns it once on the next
// engine of the same class. The key is never shown: only whether one is set.
import { useCallback, useEffect, useState } from "react";

import { api } from "@/state/store";
import { t } from "@/lib/i18n";
import { Card, Switch } from "./SettingsPrimitives";

interface AnswerChecksView {
  enabled: boolean;
  threshold: number;
  keySet: boolean;
  via: "typesafe" | "vercel-gateway" | null;
  available: boolean;
  refusal: "hosted" | "hipaa" | "no_key" | null;
  min: number;
  max: number;
}

const inputClass = "w-20 rounded-lg border border-hairline/40 bg-inset px-2 py-1.5 text-[13px] text-ink focus:border-hairline focus:outline-none";

export function JevAnswerChecksCard() {
  const [view, setView] = useState<AnswerChecksView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [threshold, setThreshold] = useState("");

  const load = useCallback(async () => {
    try {
      const next = await api<AnswerChecksView>("/api/jev/answer-checks");
      setView(next);
      setThreshold(String(next.threshold));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const put = async (body: { enabled?: boolean; threshold?: number }) => {
    setBusy(true);
    setError(null);
    try {
      const next = await api<AnswerChecksView>("/api/jev/answer-checks", { method: "PUT", body: JSON.stringify(body) });
      setView(next);
      setThreshold(String(next.threshold));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  if (!view) return error ? <Card title={t("jev.title")}><p role="alert" className="text-[13px] text-red-400">{error}</p></Card> : null;
  const note = view.refusal === "hosted" ? t("jev.hosted") : view.refusal === "hipaa" ? t("jev.hipaa") : view.refusal === "no_key" ? t("jev.noKey") : null;
  return (
    <Card title={t("jev.title")} subtitle={t("jev.intro")}>
      <div className="flex items-center justify-between gap-3">
        <span id="jev-answer-checks" className="text-[13px] text-ink">{t("jev.toggle")}</span>
        <Switch aria-labelledby="jev-answer-checks" checked={view.enabled} disabled={busy || !view.available}
          onClick={() => void put({ enabled: !view.enabled })} />
      </div>
      <label className="mt-3 flex items-center gap-2 text-[13px] text-ink">
        {t("jev.threshold")}
        <input type="number" className={inputClass} min={view.min} max={view.max} step={0.05} value={threshold} disabled={busy || !view.available}
          onChange={(event) => setThreshold(event.target.value)}
          onBlur={() => {
            const value = Number(threshold);
            if (Number.isFinite(value) && value !== view.threshold) void put({ threshold: value });
          }} />
      </label>
      <p className="mt-2 text-[12px] text-ink-secondary">{t("jev.privacy")}</p>
      {note && <p className="mt-1 text-[12px] text-amber-500">{note}</p>}
      {error && <p role="alert" className="mt-2 text-[13px] text-red-400">{error}</p>}
    </Card>
  );
}
