// Settings → Engines and tiers → Model classes (docs/chibitek/engine-tiers.md,
// "Model classes"): every graded model and effort with its class, score,
// cost per task, speed, source and date; a class override per model; the
// Intelligence Index bands; "Refresh now"; and the attributions Artificial
// Analysis and LMArena require. A refresh or an override regenerates the
// tier ladders on the server, so `onChanged` reloads them.
import { Fragment, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";

import { api } from "@/state/store";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import { setModelClassesReport, useModelClassesReport, type ClassSource, type GradedModelView, type ModelClassesReport } from "@/lib/model-classes";
import { MODEL_CLASSES, type ModelClass } from "../../shared/engine-tiers";
import type { EffortLevel } from "../../shared/wire";
import { ClassBadge, effortLabel } from "./ModelPicker";
import { Card } from "./SettingsPrimitives";

const selectClass = "rounded-lg border border-hairline/40 bg-inset px-2 py-1 text-[12px] text-ink focus:border-hairline focus:outline-none [color-scheme:dark]";
const buttonClass = "rounded-lg bg-control px-3 py-1.5 text-[13px] text-ink hover:brightness-110 disabled:opacity-40";
const inputClass = "w-16 rounded-lg border border-hairline/40 bg-inset px-2 py-1 text-[13px] text-ink tabular-nums focus:border-hairline focus:outline-none";

const sourceLabel = (source: ClassSource) => t(`modelClasses.source.${source}` as LocaleKey);
const variantEffort = (effort: string) =>
  effort === "default" || effort === "non-reasoning" ? t(`modelClasses.effort.${effort}` as LocaleKey) : effortLabel(effort as EffortLevel);
const money = (value: number | null | undefined) => (value === null || value === undefined ? "" : `$${value.toFixed(2)}`);
const speed = (value: number | null | undefined) => (value === null || value === undefined ? "" : t("modelClasses.tokensPerSecond", { value: Math.round(value) }));
const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "");

/** Models in class order, each class in ladder order; unclassed ones last. */
function ordered(report: ModelClassesReport): GradedModelView[] {
  const byId = new Map(report.models.map((model) => [model.id, model]));
  const listed = MODEL_CLASSES.flatMap((modelClass) => report.classes[modelClass].flatMap((id) => byId.get(id) ?? []));
  return [...listed, ...report.models.filter((model) => !listed.includes(model))];
}

export function ModelClassesCard({ onChanged }: { onChanged?: () => void }) {
  const report = useModelClassesReport();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [bands, setBands] = useState<Record<string, string> | null>(null);

  const call = async (key: string, path: string, init: RequestInit) => {
    setBusy(key);
    setError(null);
    try {
      setModelClassesReport(await api<ModelClassesReport>(path, init));
      onChanged?.();
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return false;
    } finally {
      setBusy(null);
    }
  };

  if (!report) {
    return (
      <Card title={t("modelClasses.title")}>
        <Loader2 size={16} className="animate-spin text-ink-secondary" aria-label={t("engineTiers.loading")} />
      </Card>
    );
  }

  const aa = report.artificialAnalysis;
  const shownBands = bands ?? { Mezcal: String(report.bands.Mezcal), Plata: String(report.bands.Plata), Reposado: String(report.bands.Reposado) };
  const saveBands = async () => {
    const next = { Mezcal: Number(shownBands.Mezcal), Plata: Number(shownBands.Plata), Reposado: Number(shownBands.Reposado) };
    if (await call("bands", "/api/model-levels/bands", { method: "PUT", body: JSON.stringify({ bands: next }) })) setBands(null);
  };
  const override = (model: GradedModelView, modelClass: ModelClass | null) =>
    void call(model.id, `/api/model-levels/overrides/${encodeURIComponent(model.id)}`, { method: "PUT", body: JSON.stringify({ modelClass }) });

  return (
    <Card title={t("modelClasses.title")} subtitle={t("modelClasses.intro")}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 text-[12px] leading-relaxed text-ink-secondary">
          <p>{aa.keyConfigured ? t("modelClasses.keySet") : t("modelClasses.keyMissing")}</p>
          {aa.fetchedAt && <p>{t("modelClasses.dataFrom", { date: aa.fetchedAt.slice(0, 10) })}</p>}
          {aa.scale && <p>{t("modelClasses.rescaled", { pairs: String(aa.scale.pairs) })}</p>}
          <p>{report.chibitekRankings ? t("modelClasses.rankingsWeek", { week: report.chibitekRankings.week }) : t("modelClasses.rankingsMissing")}</p>
          {report.lastRefresh && (
            <p role="status">
              {report.lastRefresh.ok
                ? t("modelClasses.lastRefresh", { time: when(report.lastRefresh.at) })
                : t("modelClasses.lastRefreshFailed", { time: when(report.lastRefresh.at), errors: report.lastRefresh.errors.join("; ") })}
            </p>
          )}
        </div>
        <button type="button" className={cn(buttonClass, "flex items-center gap-1.5")} disabled={busy !== null}
          onClick={() => void call("refresh", "/api/model-levels/refresh", { method: "POST" })}>
          {busy === "refresh" ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
          {busy === "refresh" ? t("modelClasses.refreshing") : t("modelClasses.refreshNow")}
        </button>
      </div>
      {error && <p role="alert" className="mt-2 text-[13px] text-red-400">{error}</p>}

      <fieldset className="mt-3 rounded-lg bg-inset p-3">
        <legend className="px-1 text-[13px] font-medium text-ink">{t("modelClasses.bands")}</legend>
        <p className="text-[12px] text-ink-secondary">{t("modelClasses.bandsHint")}</p>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          {(["Mezcal", "Plata", "Reposado"] as const).map((name) => (
            <label key={name} className="flex items-center gap-1.5 text-[13px] text-ink">
              {name}
              <input type="number" min={0} max={100} step={0.1} className={inputClass} value={shownBands[name]}
                onChange={(event) => setBands({ ...shownBands, [name]: event.target.value })} />
            </label>
          ))}
          <button type="button" className={buttonClass} disabled={busy !== null || bands === null} onClick={() => void saveBands()}>
            {t("modelClasses.saveBands")}
          </button>
          {report.bands.custom && (
            <button type="button" className="text-[12px] text-ink-secondary hover:text-ink" disabled={busy !== null}
              onClick={() => { setBands(null); void call("bands", "/api/model-levels/bands", { method: "PUT", body: JSON.stringify({ bands: null }) }); }}>
              {t("modelClasses.resetBands")}
            </button>
          )}
        </div>
      </fieldset>

      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-left text-[12.5px]" data-model-classes>
          <thead className="text-[11.5px] text-ink-secondary">
            <tr>
              <th className="py-1 pr-2 font-normal">{t("modelClasses.col.model")}</th>
              <th className="py-1 pr-2 font-normal">{t("modelClasses.col.effort")}</th>
              <th className="py-1 pr-2 text-right font-normal">{t("modelClasses.col.score")}</th>
              <th className="py-1 pr-2 text-right font-normal">{t("modelClasses.col.costPerTask")}</th>
              <th className="py-1 pr-2 text-right font-normal">{t("modelClasses.col.speed")}</th>
              <th className="py-1 pr-2 font-normal">{t("modelClasses.col.class")}</th>
              <th className="py-1 pr-2 font-normal">{t("modelClasses.col.source")}</th>
              <th className="py-1 font-normal">{t("modelClasses.col.override")}</th>
            </tr>
          </thead>
          <tbody>
            {ordered(report).map((model) => {
              const grade = model.modelClass;
              const variants = grade.variants.length ? grade.variants : [null];
              return (
                <Fragment key={model.id}>
                  {variants.map((variant, index) => (
                    <tr key={`${model.id}-${variant?.effort ?? "none"}`} className={cn("align-middle", index === 0 && "border-t border-hairline/20")}>
                      {index === 0 && (
                        <td rowSpan={variants.length} className="py-1 pr-2 align-top text-ink">{model.label}</td>
                      )}
                      <td className={cn("py-1 pr-2", variant && !variant.used ? "text-ink-secondary/60" : "text-ink-secondary")}>
                        {variant ? variantEffort(variant.effort) : ""}
                        {variant && !variant.used && <span className="ml-1 text-[11px]">({t("modelClasses.notCounted")})</span>}
                      </td>
                      <td className="py-1 pr-2 text-right tabular-nums text-ink-secondary">{variant ? variant.intelligence : ""}</td>
                      <td className="py-1 pr-2 text-right tabular-nums text-ink-secondary">{money(variant?.costPerTask)}</td>
                      <td className="py-1 pr-2 text-right tabular-nums text-ink-secondary">{speed(variant?.tokensPerSecond)}</td>
                      {index === 0 && (
                        <>
                          <td rowSpan={variants.length} className="py-1 pr-2 align-top">
                            <span className="flex flex-wrap items-center gap-1.5">
                              <ClassBadge modelClass={grade.modelClass} />
                              {grade.score !== undefined && <span className="tabular-nums text-ink">{grade.score}</span>}
                              {grade.percentile !== undefined && grade.score === undefined && (
                                <span className="tabular-nums text-ink-secondary">{t("modelClasses.percentile", { value: Math.round(grade.percentile * 100) })}</span>
                              )}
                              {grade.estimated && <span className="text-[11px] text-warning">{t("modelClasses.estimated")}</span>}
                            </span>
                            {grade.scored && (
                              <span className="mt-0.5 block text-[11px] text-ink-secondary">{t("modelClasses.scoredAs", { name: grade.scored.modelClass })}</span>
                            )}
                          </td>
                          <td rowSpan={variants.length} className="py-1 pr-2 align-top text-ink-secondary">
                            {sourceLabel(grade.source)}
                            {grade.sourceDate && <span className="block text-[11px]">{grade.sourceDate}</span>}
                            {grade.inheritedFrom && <span className="block text-[11px]">{grade.inheritedFrom}</span>}
                          </td>
                          <td rowSpan={variants.length} className="py-1 align-top">
                            <select
                              className={selectClass}
                              aria-label={t("modelClasses.overrideFor", { model: model.label })}
                              value={grade.source === "override" ? grade.modelClass : ""}
                              disabled={busy !== null}
                              onChange={(event) => override(model, (event.target.value || null) as ModelClass | null)}
                            >
                              <option value="">{t("modelClasses.override.none")}</option>
                              {MODEL_CLASSES.map((option) => <option key={option} value={option}>{option}</option>)}
                            </select>
                          </td>
                        </>
                      )}
                    </tr>
                  ))}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="mt-3 flex flex-col gap-1 text-[11.5px] leading-relaxed text-ink-secondary" data-model-classes-attribution>
        <p>
          {t("modelClasses.attributionAa")}{" "}
          <a href="https://artificialanalysis.ai/" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-ink">
            https://artificialanalysis.ai/
          </a>
        </p>
        <p>{report.attribution.lmarena}</p>
      </div>
    </Card>
  );
}
