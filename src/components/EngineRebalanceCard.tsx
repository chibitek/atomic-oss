import { useState } from "react";
import { api } from "@/state/store";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { BOT_TIERS, type BotTier, type RebalanceLocalOption, type RebalanceResult, type RebalanceRow } from "../../shared/engine-tiers";
import { Card } from "./SettingsPrimitives";

const tierLabel = (tier: BotTier) => t(`engineTiers.tier.${tier}`);
const selectClass = "rounded-lg border border-hairline/40 bg-inset px-2 py-1.5 text-[13px] text-ink focus:border-hairline focus:outline-none [color-scheme:dark]";
const buttonClass = "rounded-lg bg-control px-3 py-1.5 text-[13px] text-ink hover:brightness-110 disabled:opacity-40";

/** A local model in a bot's engine list: its name, or, greyed, why this bot
 * cannot use it. */
export function localOptionText(option: RebalanceLocalOption): string {
  return option.blocked
    ? t("engineTiers.rebalance.localBlocked", { label: option.label, reason: t(`engineTiers.rebalance.localBlocked.${option.blocked}`) })
    : option.label;
}

export function RebalanceCard() {
  const [rows, setRows] = useState<RebalanceRow[] | null>(null);
  const [tiers, setTiers] = useState<Record<string, BotTier>>({});
  /** A local model picked by hand for a bot, as `instanceId\u0000model`. */
  const [locals, setLocals] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pin, setPin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RebalanceResult | null>(null);

  const preview = async () => {
    setBusy(true);
    setError(null);
    try {
      const { bots } = await api<{ bots: RebalanceRow[] }>("/api/engine-tiers/rebalance");
      setRows(bots);
      setTiers(Object.fromEntries(bots.map((row) => [row.botId, row.proposedTier])));
      setLocals({});
      setSelected(new Set());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    if (!rows) return;
    setBusy(true);
    setError(null);
    try {
      const changes = rows.filter((row) => selected.has(row.botId)).map((row) => {
        const local = locals[row.botId]?.split("\u0000");
        return { botId: row.botId, tier: tiers[row.botId] ?? row.proposedTier, pin,
          ...(local ? { modelSelection: { instanceId: local[0]!, model: local[1]! } } : {}) };
      });
      setResult(await api<RebalanceResult>("/api/engine-tiers/rebalance", { method: "POST", body: JSON.stringify({ changes }) }));
      setRows(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const moveAll = async () => {
    setBusy(true);
    setError(null);
    try {
      setResult(await api<RebalanceResult>("/api/engine-tiers/move-to-atomic", { method: "POST" }));
      setRows(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const names = new Map(rows?.map((row) => [row.botId, row.name]));
  return (
    <Card title={t("engineTiers.rebalance.title")} subtitle={t("engineTiers.rebalance.intro")}>
      <button type="button" className={buttonClass} disabled={busy} onClick={() => void moveAll()}>{t("engineTiers.rebalance.moveAll")}</button>
      <p className="my-2 text-[13px] text-ink-secondary">{t("engineTiers.rebalance.moveAllHelp")}</p>
      <button type="button" className={buttonClass} disabled={busy} onClick={() => void preview()}>{t("engineTiers.rebalance.preview")}</button>
      {error && <p role="alert" className="mt-2 text-[13px] text-red-400">{error}</p>}
      {result && (
        <div role="status" className="mt-2 text-[13px] text-ink-secondary">
          <p>{t("engineTiers.rebalance.applied", { count: result.applied.length })}</p>
          {result.skipped.map((skip) => (
            <p key={skip.botId}>{t("engineTiers.rebalance.skipped", { name: names.get(skip.botId) ?? skip.botId, reason: skip.reason })}</p>
          ))}
        </div>
      )}
      {rows && (
        <div className="mt-3 flex flex-col gap-3">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="text-[12px] text-ink-secondary">
                <tr>
                  <th className="py-1 pr-2 font-normal"><span className="sr-only">{t("engineTiers.rebalance.include")}</span></th>
                  <th className="py-1 pr-2 font-normal">{t("engineTiers.rebalance.bot")}</th>
                  <th className="py-1 pr-2 font-normal">{t("engineTiers.rebalance.current")}</th>
                  <th className="py-1 pr-2 font-normal">{t("engineTiers.rebalance.tier")}</th>
                  <th className="py-1 font-normal">{t("engineTiers.rebalance.proposed")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const tier = tiers[row.botId] ?? row.proposedTier;
                  const proposal = row.proposals[tier];
                  return (
                    <tr key={row.botId} className="border-t border-hairline/20 align-middle">
                      <td className="py-1.5 pr-2">
                        <input
                          type="checkbox"
                          aria-label={t("engineTiers.rebalance.select", { name: row.name })}
                          checked={selected.has(row.botId)}
                          onChange={(event) => setSelected((current) => {
                            const next = new Set(current);
                            if (event.target.checked) next.add(row.botId);
                            else next.delete(row.botId);
                            return next;
                          })}
                        />
                      </td>
                      <td className="py-1.5 pr-2 text-ink">{row.name}</td>
                      <td className="py-1.5 pr-2 text-ink-secondary">
                        {row.current.label}
                        <span className="ml-1.5 text-[12px]">{row.pinned ? t("engineTiers.rebalance.pinned") : t("engineTiers.rebalance.automatic")}</span>
                      </td>
                      <td className="py-1.5 pr-2">
                        <select
                          className={selectClass}
                          aria-label={t("engineTiers.rebalance.tierFor", { name: row.name })}
                          value={tier}
                          onChange={(event) => setTiers((current) => ({ ...current, [row.botId]: event.target.value as BotTier }))}
                        >
                          {BOT_TIERS.map((option) => <option key={option} value={option}>{tierLabel(option)}</option>)}
                        </select>
                      </td>
                      <td className={cn("py-1.5", proposal || locals[row.botId] ? "text-ink" : "text-ink-secondary")}>
                        {row.localOptions?.length ? (
                          <select
                            className={selectClass}
                            aria-label={t("engineTiers.rebalance.engineFor", { name: row.name })}
                            value={locals[row.botId] ?? ""}
                            onChange={(event) => {
                              const value = event.target.value;
                              setLocals((current) => {
                                const next = { ...current };
                                if (value) next[row.botId] = value;
                                else delete next[row.botId];
                                return next;
                              });
                              if (value) setSelected((current) => new Set(current).add(row.botId));
                            }}
                          >
                            <option value="">{proposal?.label ?? t("engineTiers.rebalance.none")}</option>
                            <optgroup label={t("engineTiers.rebalance.localGroup")}>
                              {row.localOptions.map((option) => (
                                <option key={`${option.instanceId}\u0000${option.model}`} value={`${option.instanceId}\u0000${option.model}`} disabled={Boolean(option.blocked)}>
                                  {localOptionText(option)}
                                </option>
                              ))}
                            </optgroup>
                          </select>
                        ) : (proposal?.label ?? t("engineTiers.rebalance.none"))}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <label className="flex items-center gap-2 text-[13px] text-ink">
            {t("engineTiers.rebalance.after")}
            <select className={selectClass} value={pin ? "pin" : "follow"} onChange={(event) => setPin(event.target.value === "pin")}>
              <option value="follow">{t("engineTiers.rebalance.follow")}</option>
              <option value="pin">{t("engineTiers.rebalance.pin")}</option>
            </select>
          </label>
          <div>
            <button type="button" className={buttonClass} disabled={busy || selected.size === 0} onClick={() => void apply()}>
              {t("engineTiers.rebalance.apply", { count: selected.size })}
            </button>
          </div>
        </div>
      )}
    </Card>
  );
}
