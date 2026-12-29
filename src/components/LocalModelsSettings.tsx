// Settings → AI & accounts → Local models: what Ollama has installed on the
// machine Atomic's server runs on, which bots use each model, downloads with
// progress, and removal. The server talks to Ollama (server/routes/local-models.ts).
import { useCallback, useEffect, useRef, useState } from "react";
import { Download, ExternalLink, Loader2, RefreshCw } from "lucide-react";

import {
  localModelFit,
  SUGGESTED_LOCAL_MODELS,
  suggestedModelBytes,
  validLocalModelTag,
  type LocalModelFit,
} from "../../shared/local-models";
import { api, useStore, type Bot, type InstanceInfo } from "@/state/store";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import { ConfirmDialog } from "./ConfirmDialog";
import { LocalModelSettingsRows } from "./LocalModelMemorySettings";
import { OllamaSetupButton } from "./OllamaSetupButton";
import { Card } from "./SettingsPrimitives";

export interface LocalModelUse { kind: "bot" | "engine"; id: string; name: string }

export interface InstalledLocalModel {
  name: string;
  sizeBytes: number;
  family?: string;
  parameterSize?: string;
  quantization?: string;
  modifiedAt?: string;
  cloud: boolean;
  usedBy: LocalModelUse[];
}

export interface LocalModelsListing {
  ollama: { state: "running" | "stopped" | "missing"; version?: string; models: InstalledLocalModel[]; error?: string; downloadUrl: string };
  others: Array<{ label: string; models: string[] }>;
  memoryBytes: number; runsOtherServices: boolean;
}

export interface PullState {
  name: string;
  status: string;
  total?: number;
  completed?: number;
  error?: string;
  done?: boolean;
}

const GB = 1024 ** 3;
const quietButton = "rounded-lg border border-hairline/40 px-3 py-1.5 text-[12px] text-ink-secondary hover:bg-raised/50 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50";
const inputClass = "min-w-0 flex-1 rounded-lg border border-hairline/40 bg-inset px-3 py-2 text-[13px] text-ink placeholder:text-ink-secondary focus:border-hairline focus:outline-none disabled:opacity-50";

export function formatBytes(bytes: number): string {
  if (bytes >= GB) return `${(bytes / GB).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
}

/** "8.2B · Q4_K_M · qwen3 · 5.2 GB · Sep 20, 2026" */
export function modelDetails(model: InstalledLocalModel): string {
  const date = model.modifiedAt ? new Date(model.modifiedAt) : null;
  return [
    model.parameterSize,
    model.quantization,
    model.family,
    model.cloud ? undefined : formatBytes(model.sizeBytes),
    date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : undefined,
  ].filter(Boolean).join(" · ");
}

export function pullPercent(pull: Pick<PullState, "total" | "completed">): number | null {
  if (!pull.total) return null;
  return Math.min(100, Math.round(((pull.completed ?? 0) / pull.total) * 100));
}

const FIT_KEY: Record<LocalModelFit, LocaleKey> = {
  fits: "settings.localModels.fit.fits",
  tight: "settings.localModels.fit.tight",
  tooBig: "settings.localModels.fit.tooBig",
};

/** Engines whose model list offers this Ollama model (their Custom rows). */
export function enginesOffering(name: string, instances: readonly InstanceInfo[]): Array<{ instance: InstanceInfo; modelId: string }> {
  const out: Array<{ instance: InstanceInfo; modelId: string }> = [];
  for (const instance of instances) {
    if (instance.snapshot.state !== "available" || instance.policy || instance.readOnly) continue;
    const option = instance.models.options.find((row) => row.id === `ollama::${name}` || row.id === `local_ollama::${name}`);
    if (option) out.push({ instance, modelId: option.id });
  }
  return out;
}

/** Reads the pull route's NDJSON lines into `onEvent` until it ends. */
export async function readPullStream(body: ReadableStream<Uint8Array>, onEvent: (event: Record<string, unknown>) => void): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  for (;;) {
    const { value, done } = await reader.read();
    buffered += done ? `${decoder.decode()}\n` : decoder.decode(value, { stream: true });
    let newline = buffered.indexOf("\n");
    while (newline >= 0) {
      const line = buffered.slice(0, newline).trim();
      buffered = buffered.slice(newline + 1);
      if (line) {
        try { onEvent(JSON.parse(line) as Record<string, unknown>); } catch { /* a partial line from a dropped stream */ }
      }
      newline = buffered.indexOf("\n");
    }
    if (done) return;
  }
}

function UseForBot({ model }: { model: InstalledLocalModel }) {
  const { state, dispatch } = useStore();
  const [open, setOpen] = useState(false);
  const [botId, setBotId] = useState("");
  const [engineId, setEngineId] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const engines = enginesOffering(model.name, state.instances);
  const bots: Bot[] = state.bots;
  if (!open) {
    return (
      <button type="button" onClick={() => { setOpen(true); setDone(null); }} className={quietButton}>
        {t("settings.localModels.useForBot")}
      </button>
    );
  }
  const engine = engines.find((row) => row.instance.instanceId === engineId) ?? engines[0];
  const bot = bots.find((row) => row.id === botId) ?? bots[0];
  return (
    <div className="mt-2 flex w-full flex-col gap-2 rounded-xl border border-hairline/40 p-3">
      {engines.length === 0 || bots.length === 0 ? (
        <p className="text-[12px] leading-relaxed text-ink-secondary">
          {bots.length === 0 ? t("settings.localModels.useNoBots") : t("settings.localModels.useNoEngine")}
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-ink-secondary">
          <label className="flex items-center gap-1.5">
            {t("settings.localModels.useBot")}
            <select value={bot?.id ?? ""} onChange={(event) => setBotId(event.target.value)} className="rounded-lg border border-hairline/40 bg-inset px-2 py-1.5 text-[12px] text-ink">
              {bots.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-1.5">
            {t("settings.localModels.useEngine")}
            <select value={engine?.instance.instanceId ?? ""} onChange={(event) => setEngineId(event.target.value)} className="rounded-lg border border-hairline/40 bg-inset px-2 py-1.5 text-[12px] text-ink">
              {engines.map((row) => <option key={row.instance.instanceId} value={row.instance.instanceId}>{row.instance.displayName}</option>)}
            </select>
          </label>
          <button
            type="button"
            disabled={!bot || !engine}
            onClick={() => {
              if (!bot || !engine) return;
              dispatch({ type: "setModel", botId: bot.id, selection: { instanceId: engine.instance.instanceId, model: engine.modelId } });
              setDone(t("settings.localModels.useDone", { bot: bot.name, model: model.name }));
            }}
            className="rounded-lg bg-raised px-3 py-1.5 text-[12px] text-ink hover:bg-raised-hover disabled:opacity-50"
          >
            {t("settings.localModels.useConfirm")}
          </button>
        </div>
      )}
      {done && <p role="status" className="text-[12px] text-success">{done}</p>}
      <button type="button" onClick={() => setOpen(false)} className="w-fit text-[12px] text-ink-secondary hover:text-ink">{t("common.close")}</button>
    </div>
  );
}

function InstalledRow({ model, onRemove, busy }: { model: InstalledLocalModel; onRemove: () => void; busy: boolean }) {
  const users = model.usedBy.map((use) => use.name).join(", ");
  return (
    <li className="border-t border-hairline/30 py-2.5 first:border-t-0" data-local-model={model.name}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="min-w-0 break-all font-mono text-[13px] text-ink">{model.name}</span>
        {model.cloud && (
          <span className="rounded bg-control px-1.5 py-0.5 text-[10.5px] font-medium text-ink-secondary">{t("settings.localModels.cloud")}</span>
        )}
        <span className="flex-1" />
        <UseForBot model={model} />
        <button type="button" onClick={onRemove} disabled={busy || model.usedBy.length > 0} title={model.usedBy.length ? t("settings.localModels.removeInUse") : undefined} className={cn(quietButton, "text-danger hover:text-danger")}>
          {t("settings.localModels.remove")}
        </button>
      </div>
      <p className="mt-0.5 text-[12px] text-ink-secondary">{modelDetails(model)}</p>
      <p className="mt-0.5 text-[12px] text-ink-secondary">
        {users ? t("settings.localModels.usedBy", { names: users }) : t("settings.localModels.unused")}
      </p>
    </li>
  );
}

function PullProgress({ pull, onCancel }: { pull: PullState; onCancel: () => void }) {
  const percent = pullPercent(pull);
  const running = !pull.done && !pull.error;
  return (
    <div className="mt-3 rounded-xl border border-hairline/40 p-3" aria-live="polite">
      <div className="flex items-center gap-2 text-[12.5px] text-ink">
        {running && <Loader2 size={13} className="animate-spin text-ink-secondary" />}
        <span className="min-w-0 flex-1 truncate">
          {pull.done ? t("settings.localModels.pullDone", { name: pull.name })
            : pull.error ? t("settings.localModels.pullFailed", { name: pull.name })
              : t("settings.localModels.pulling", { name: pull.name })}
        </span>
        {running && <button type="button" onClick={onCancel} className={quietButton}>{t("common.cancel")}</button>}
      </div>
      {running && (
        <>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-control" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined} aria-label={t("settings.localModels.pulling", { name: pull.name })}>
            <div className="h-full rounded-full bg-accent transition-[width] motion-reduce:transition-none" style={{ width: `${percent ?? 0}%` }} />
          </div>
          <p className="mt-1 text-[11.5px] text-ink-secondary">
            {percent === null ? pull.status : t("settings.localModels.pullProgress", { percent: String(percent), done: formatBytes(pull.completed ?? 0), total: formatBytes(pull.total ?? 0) })}
          </p>
        </>
      )}
      {pull.error && <p role="alert" className="mt-1 text-[12px] text-danger">{pull.error}</p>}
    </div>
  );
}

function GetModels({ listing, pulling, onPull }: { listing: LocalModelsListing; pulling: boolean; onPull: (name: string) => void }) {
  const [custom, setCustom] = useState("");
  const installed = new Set(listing.ollama.models.map((model) => model.name));
  const customValid = validLocalModelTag(custom.trim());
  return (
    <div className="mt-3 rounded-xl border border-hairline/40 p-3">
      <p className="text-[12px] leading-relaxed text-ink-secondary">
        {listing.memoryBytes > 0
          ? t("settings.localModels.getIntroMemory", { memory: `${Math.round(listing.memoryBytes / GB)} GB` })
          : t("settings.localModels.getIntro")}
      </p>
      <ul className="mt-2">
        {SUGGESTED_LOCAL_MODELS.map((model) => {
          const fit = localModelFit(suggestedModelBytes(model), listing.memoryBytes);
          const have = installed.has(model.tag);
          return (
            <li key={model.tag} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-hairline/30 py-2 first:border-t-0" data-suggested-model={model.tag}>
              <div className="min-w-0 flex-1">
                <div className="text-[13px] text-ink">{model.label} <span className="font-mono text-[12px] text-ink-secondary">{model.tag}</span></div>
                <div className="text-[12px] text-ink-secondary">
                  {t("settings.localModels.about", { size: `${model.sizeGb} GB` })} · {model.note}
                </div>
              </div>
              <span className={cn("text-[11.5px]", fit === "fits" ? "text-success" : fit === "tight" ? "text-warning" : "text-danger")}>{t(FIT_KEY[fit])}</span>
              <button type="button" disabled={pulling || have} onClick={() => onPull(model.tag)} className={cn(quietButton, "flex items-center gap-1.5")}>
                {have ? t("settings.localModels.installed") : <><Download size={12} />{t("settings.localModels.download")}</>}
              </button>
            </li>
          );
        })}
      </ul>
      <form
        className="mt-3 flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!customValid || pulling) return;
          onPull(custom.trim());
          setCustom("");
        }}
      >
        <input
          value={custom}
          onChange={(event) => setCustom(event.target.value)}
          placeholder={t("settings.localModels.customPlaceholder")}
          aria-label={t("settings.localModels.customLabel")}
          autoComplete="off"
          spellCheck={false}
          disabled={pulling}
          className={inputClass}
        />
        <button type="submit" disabled={pulling || !customValid} className={cn(quietButton, "flex shrink-0 items-center gap-1.5")}>
          <Download size={12} />{t("settings.localModels.download")}
        </button>
      </form>
      <a href="https://ollama.com/search?c=tools" target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 text-[12px] text-accent hover:underline">
        {t("settings.localModels.browseOllama")}<ExternalLink size={11} aria-hidden="true" />
      </a>
    </div>
  );
}

export function LocalModelsView({
  listing, loadError, pull, removing, onRefresh, onPull, onCancelPull, onRemove,
}: {
  listing: LocalModelsListing | null;
  loadError: string | null;
  pull: PullState | null;
  removing: string | null;
  onRefresh: () => void;
  onPull: (name: string) => void;
  onCancelPull: () => void;
  onRemove: (model: InstalledLocalModel) => void;
}) {
  const [getOpen, setGetOpen] = useState(false);
  const ollama = listing?.ollama;
  const pulling = Boolean(pull && !pull.done && !pull.error);
  return (
    <Card title={t("settings.localModels.title")} subtitle={t("settings.localModels.subtitle")}>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-[12.5px]">
        <span className={cn("size-1.5 rounded-full", ollama?.state === "running" ? "bg-success" : "bg-raised-hover")} />
        <span className="min-w-0 flex-1 text-ink-secondary">
          {!listing ? (loadError ?? t("settings.localModels.checking"))
            : ollama?.state === "running" ? ollama.version ? t("settings.localModels.runningVersion", { version: ollama.version }) : t("settings.localModels.running")
              : ollama?.state === "stopped" ? t("settings.localModels.stopped") : t("settings.localModels.missing")}
        </span>
        {(ollama?.state === "missing" || ollama?.state === "stopped") && <OllamaSetupButton state={ollama.state} onDone={onRefresh} />}
        <button type="button" onClick={onRefresh} className="rounded-lg p-1.5 text-ink-secondary hover:bg-raised hover:text-ink" aria-label={t("settings.localModels.refresh")} title={t("settings.localModels.refresh")}>
          <RefreshCw size={14} />
        </button>
      </div>
      {ollama?.error && <p role="alert" className="mt-1 text-[12px] text-danger">{ollama.error}</p>}

      {ollama?.state === "running" && (
        <>
          <div className="mt-3 text-[11.5px] font-medium uppercase tracking-wide text-ink-secondary">{t("settings.localModels.installedTitle")}</div>
          {ollama.models.length === 0 ? (
            <p className="mt-1 text-[12.5px] text-ink-secondary">{t("settings.localModels.none")}</p>
          ) : (
            <ul className="mt-1">
              {ollama.models.map((model) => (
                <InstalledRow key={model.name} model={model} busy={removing === model.name} onRemove={() => onRemove(model)} />
              ))}
            </ul>
          )}
          {pull && <PullProgress pull={pull} onCancel={onCancelPull} />}
          <button type="button" onClick={() => setGetOpen(!getOpen)} aria-expanded={getOpen} className={cn(quietButton, "mt-3 flex items-center gap-1.5")}>
            <Download size={13} />{t("settings.localModels.getModels")}
          </button>
          {getOpen && listing && <GetModels listing={listing} pulling={pulling} onPull={onPull} />}
        </>
      )}

      {listing && listing.others.length > 0 && (
        <div className="mt-4">
          <div className="text-[11.5px] font-medium uppercase tracking-wide text-ink-secondary">{t("settings.localModels.othersTitle")}</div>
          {listing.others.map((server) => (
            <p key={server.label} className="mt-1 text-[12.5px] text-ink-secondary">
              <span className="font-medium text-ink">{server.label}</span>: {server.models.join(", ")}
            </p>
          ))}
        </div>
      )}
      <LocalModelSettingsRows runsOtherServices={listing?.runsOtherServices} />
    </Card>
  );
}

export function LocalModelsSettings() {
  const { refreshInstances } = useStore();
  const [listing, setListing] = useState<LocalModelsListing | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pull, setPull] = useState<PullState | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<InstalledLocalModel | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    try {
      setListing(await api<LocalModelsListing>("/api/local-models"));
      setLoadError(null);
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => () => abortRef.current?.abort(), []);

  const startPull = async (name: string) => {
    if (abortRef.current) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setPull({ name, status: "" });
    try {
      const response = await fetch("/api/local-models/pull", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        const body = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error ?? `${response.status} ${response.statusText}`);
      }
      let last: PullState = { name, status: "" };
      await readPullStream(response.body, (event) => {
        last = {
          name,
          status: typeof event.status === "string" ? event.status : last.status,
          total: typeof event.total === "number" ? event.total : last.total,
          completed: typeof event.completed === "number" ? event.completed : last.completed,
          ...(typeof event.error === "string" ? { error: event.error } : {}),
          ...(event.done === true ? { done: true } : {}),
        };
        setPull(last);
      });
      if (!last.done && !last.error) setPull({ ...last, error: t("settings.localModels.pullStopped") });
      if (last.done) await Promise.all([load(), Promise.resolve(refreshInstances()).catch(() => {})]);
    } catch (cause) {
      if (controller.signal.aborted) setPull(null);
      else setPull({ name, status: "", error: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      abortRef.current = null;
    }
  };

  const remove = async (model: InstalledLocalModel) => {
    setConfirm(null);
    setRemoving(model.name);
    setRemoveError(null);
    try {
      await api(`/api/local-models?name=${encodeURIComponent(model.name)}`, { method: "DELETE" });
      await Promise.all([load(), Promise.resolve(refreshInstances()).catch(() => {})]);
    } catch (cause) {
      setRemoveError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRemoving(null);
    }
  };

  return (
    <>
      <LocalModelsView
        listing={listing}
        loadError={loadError}
        pull={pull}
        removing={removing}
        onRefresh={() => void load()}
        onPull={(name) => void startPull(name)}
        onCancelPull={() => abortRef.current?.abort()}
        onRemove={(model) => setConfirm(model)}
      />
      {removeError && <p role="alert" className="-mt-2 px-1 text-[12px] text-danger">{removeError}</p>}
      <ConfirmDialog
        open={confirm !== null}
        title={t("settings.localModels.removeTitle", { name: confirm?.name ?? "" })}
        body={confirm?.cloud ? t("settings.localModels.removeCloudBody") : t("settings.localModels.removeBody", { size: formatBytes(confirm?.sizeBytes ?? 0) })}
        confirmLabel={t("settings.localModels.remove")}
        onCancel={() => setConfirm(null)}
        onConfirm={() => { if (confirm) void remove(confirm); }}
      />
    </>
  );
}
