// Settings → General → Primary Bot (Chibi): whether Chibi sweeps on its
// own, how often, when it stays quiet, a manual sweep, and what recent
// sweeps found and cost (server/primary-bot.ts).
import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Radar } from "lucide-react";

import { api } from "@/state/store";
import { t } from "@/lib/i18n";
import { costLabel, intervalLabel, minutesToTime, sweepSummary, timeToMinutes } from "@/lib/primary-bot";
import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";
import { PRIMARY_BOT_INTERVALS, type PrimaryBotSettings as Settings, type PrimaryBotView } from "../../shared/primary-bot";
import { Card, SettingRow, Switch } from "./SettingsPrimitives";

const HISTORY_SHOWN = 8;
const POLL_MS = 2_000;

/** Workspace settings: shown to the owner and admins only. */
export function PrimaryBotSettings() {
  return useOwnerOrAdmin() === true ? <PrimaryBotSettingsCard /> : null;
}

function PrimaryBotSettingsCard() {
  const [view, setView] = useState<PrimaryBotView | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [sweeping, setSweeping] = useState(false);
  const alive = useRef(true);

  const load = useCallback(async () => {
    try {
      const next = await api<PrimaryBotView>("/api/primary-bot");
      if (alive.current) setView(next);
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : t("primaryBot.error"));
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
  }, [load]);

  // A sweep that outlasts the request keeps the history fresh until it ends.
  useEffect(() => {
    if (!view?.running) return;
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [view?.running, load]);

  const save = async (patch: Partial<Settings>) => {
    setSaving(true);
    setError("");
    try {
      const next = await api<PrimaryBotView>("/api/primary-bot", { method: "PUT", body: JSON.stringify(patch) });
      if (alive.current) setView(next);
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : t("primaryBot.error"));
    } finally {
      if (alive.current) setSaving(false);
    }
  };

  const sweepNow = async () => {
    setSweeping(true);
    setError("");
    try {
      const result = await api<{ view: PrimaryBotView }>("/api/primary-bot/sweep", { method: "POST", timeoutMs: 30_000 });
      if (alive.current) setView(result.view);
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : t("primaryBot.error"));
    } finally {
      if (alive.current) setSweeping(false);
    }
  };

  if (!view) {
    return (
      <Card title={t("primaryBot.title")} subtitle={t("primaryBot.subtitle")}>
        {error ? <p role="alert" className="text-[12px] text-danger">{error}</p> : <p className="text-[12px] text-ink-secondary">{t("primaryBot.loading")}</p>}
      </Card>
    );
  }

  const { settings } = view;
  const busy = saving || sweeping || view.running;
  const quietTime = (field: "start" | "end", value: string) => {
    const minutes = timeToMinutes(value);
    if (minutes === null || minutes === settings.quietHours[field]) return;
    void save({ quietHours: { ...settings.quietHours, [field]: minutes } });
  };

  return (
    <Card title={t("primaryBot.title")} subtitle={t("primaryBot.subtitle")}>
      <div>
        <SettingRow title={t("primaryBot.enabled.title")} subtitle={t("primaryBot.enabled.subtitle")}>
          <Switch
            checked={settings.enabled}
            disabled={saving}
            aria-label={t("primaryBot.enabled.title")}
            onClick={() => void save({ enabled: !settings.enabled })}
          />
        </SettingRow>
        <SettingRow title={t("primaryBot.interval.title")} subtitle={t("primaryBot.interval.subtitle")}>
          <select
            aria-label={t("primaryBot.interval.title")}
            value={settings.intervalMinutes}
            disabled={saving || !settings.enabled}
            onChange={(event) => void save({ intervalMinutes: Number(event.target.value) as Settings["intervalMinutes"] })}
            className="w-full rounded-lg border border-hairline/40 bg-inset px-3 py-2 text-[13px] text-ink disabled:opacity-50"
          >
            {PRIMARY_BOT_INTERVALS.map((minutes) => <option key={minutes} value={minutes}>{intervalLabel(minutes)}</option>)}
          </select>
        </SettingRow>
        <SettingRow title={t("primaryBot.quiet.title")} subtitle={t("primaryBot.quiet.subtitle")}>
          <div className="flex flex-col items-start gap-2 sm:items-end">
            <Switch
              checked={settings.quietHours.enabled}
              disabled={saving || !settings.enabled}
              aria-label={t("primaryBot.quiet.title")}
              onClick={() => void save({ quietHours: { ...settings.quietHours, enabled: !settings.quietHours.enabled } })}
            />
            {settings.quietHours.enabled && (
              <div className="flex items-center gap-1.5 text-[12px] text-ink-secondary">
                <input
                  type="time"
                  aria-label={t("primaryBot.quiet.from")}
                  defaultValue={minutesToTime(settings.quietHours.start)}
                  key={`start-${settings.quietHours.start}`}
                  disabled={saving || !settings.enabled}
                  onBlur={(event) => quietTime("start", event.target.value)}
                  className="rounded-md border border-hairline/40 bg-inset px-2 py-1 text-[12.5px] tabular-nums text-ink disabled:opacity-50"
                />
                <span>{t("primaryBot.quiet.to")}</span>
                <input
                  type="time"
                  aria-label={t("primaryBot.quiet.until")}
                  defaultValue={minutesToTime(settings.quietHours.end)}
                  key={`end-${settings.quietHours.end}`}
                  disabled={saving || !settings.enabled}
                  onBlur={(event) => quietTime("end", event.target.value)}
                  className="rounded-md border border-hairline/40 bg-inset px-2 py-1 text-[12.5px] tabular-nums text-ink disabled:opacity-50"
                />
              </div>
            )}
          </div>
        </SettingRow>
        <SettingRow title={t("primaryBot.sweep.title")} subtitle={t("primaryBot.sweep.subtitle")}>
          <button
            type="button"
            disabled={busy || !settings.enabled}
            onClick={() => void sweepNow()}
            className="flex items-center justify-center gap-1.5 rounded-lg bg-control px-3 py-1.5 text-[13px] text-ink hover:bg-raised-hover disabled:opacity-50"
          >
            {sweeping || view.running ? <Loader2 size={13} className="animate-spin" aria-hidden /> : <Radar size={13} aria-hidden />}
            {sweeping || view.running ? t("primaryBot.sweep.running") : t("primaryBot.sweep.button")}
          </button>
        </SettingRow>
      </div>
      {error && <p role="alert" className="mt-2 text-[12px] text-danger">{error}</p>}
      <div className="mt-3 border-t border-hairline/40 pt-3">
        <div className="text-[13px] font-medium text-ink">{t("primaryBot.history.title")}</div>
        {view.history.length === 0 ? (
          <p className="mt-1 text-[12px] text-ink-secondary">{t("primaryBot.history.empty")}</p>
        ) : (
          <ul className="mt-2 flex flex-col gap-1.5" aria-label={t("primaryBot.history.title")}>
            {view.history.slice(0, HISTORY_SHOWN).map((record) => (
              <li key={record.id} className="flex items-baseline justify-between gap-3 text-[12px]">
                <span className="min-w-0 text-ink-secondary">
                  <span className="tabular-nums text-ink">{new Date(record.at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
                  {" "}{sweepSummary(record)}
                </span>
                <span className="shrink-0 tabular-nums text-ink-secondary">{costLabel(record.costUsd)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}
