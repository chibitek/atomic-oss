// "Bring your AI team": pick a source (Hermes, Grok Bot) and its folder,
// preview what it holds, choose what to bring over, import. The server reads
// the folder on both steps; this component only ever sends the folder path
// and the keys of the chosen items, and never receives a secret value or a
// bot's instructions. Everything imported starts paused or switched off.
import { useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Download, FolderOpen, Loader2, Search } from "lucide-react";

import { cn, FULL_NAME_CLASS } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import type { Routine } from "@/lib/routines";
import { api, useStore, type Bot } from "@/state/store";
import { sourceKey, type SourceId } from "./harness-import-wording";

export type AppStatus = "ready" | "coming-soon" | "not-in-nexus";
export interface GrokApp { slug: string; label: string; connector: string | null; status: AppStatus; bots: string[] }

export { sourceKey, type SourceId };
export interface ImportSource { id: SourceId; label: string; found: Array<{ root: string; bots: number; skills?: number }> }

export interface McpServerPreview {
  name: string;
  transport: string;
  target: string;
  envVars: string[];
  bots: string[];
  enabledInSource: boolean;
  alreadyAdded: string | null;
}

export interface GrokPreview {
  counts: { bots: number; skills: number; routines: number; playbooks: number; skipped: number; secrets: number; memoryBots: number; mcpServers?: number };
  bots: Array<{ key: string; name: string; title: string; chiefOfStaff: boolean; engine: string; engineId: string | null; mergesInto: string | null; offered: string | null; memory: { files: number; bytes: number }; alreadyImported: boolean; secrets: number; personalDetails: boolean; apps: Array<{ slug: string; label: string; status: AppStatus }>; notes?: string[] }>;
  apps: GrokApp[];
  engines: Array<{ id: string; label: string; paid: boolean }>;
  rooms: Array<{ key: string; name: string; members: string[]; offered: string; alreadyImported: boolean }>;
  skills: Array<{ slug: string; offered: string | null; description: string; owners: string[]; alreadyImported: boolean; secrets: number }>;
  routines: Array<{ key: string; name: string; botKey: string; botName: string; kind: "routine" | "playbook"; schedule: string; enabledInSource: boolean; untrusted: boolean; alreadyImported: boolean; secrets: number }>;
  secrets: Array<{ kind: string; item: string; field: string; type: string; envVar: string; masked: string }>;
  personalDetails: Array<{ kind: string; item: string; field: string; findings: string[] }>;
  skipped: Array<{ kind: string; name: string; reason: string }>;
  limits: string[];
  mcpServers?: McpServerPreview[];
  /** Conversation history: counts only once the person asks for it. */
  history?: HistoryPreview;
}

export interface HistoryPreview {
  requested: boolean;
  available: number;
  bots: Array<{
    key: string;
    name: string;
    threads: number;
    messages: number;
    alreadyImported: number;
    files: { copied: number; copiedBytes: number; skipped: number; skippedBytes: number };
    unreadable: boolean;
  }>;
  budgetBytes: number;
}

export interface HistoryResult {
  threads: number;
  messages: number;
  alreadyImported: number;
  files: { copied: number; copiedBytes: number; tooLarge: number; unsupported: number; missing: number };
  botIds: string[];
  unreadable: string[];
}

export interface GrokApplyResult {
  section: string | null;
  mergedChief: string | null;
  created: { bots: Array<{ id: string; name: string }>; skills: number; routines: number; playbooks: number; memoryFiles: number; rooms: number; mcpServers?: string[] };
  alreadyImported: { bots: string[]; skills: number; routines: number; playbooks: number; memoryFiles: number; rooms: number; mcpServers?: string[] };
  skipped: Array<{ kind: string; name: string; reason: string }>;
  apps: GrokApp[];
  needsAttention: {
    envVars: Array<{ envVar: string; type: string; usedBy: string[] }>;
    personalDetails: string[];
    pausedRoutines: number;
    skillsOff: number;
    playbookTriggers: string[];
    engines: Array<{ bot: string; engine: string }>;
    untrustedRoutines: string[];
    notes?: string[];
  };
  history?: HistoryResult | { error: string };
  bots?: Bot[];
  routines?: Routine[];
}

export type GroupKey = "bots" | "skills" | "routines" | "rooms" | "mcpServers";
export type Selection = Record<GroupKey, Set<string>>;

/** What starts ticked: everything new, except jobs that were off in Grok Bot
 * and items offered only as a choice (an empty bot, a personal skill, an
 * exact copy, a built-in Grok Bot skill, a group room). */
export function initialSelection(preview: GrokPreview): Selection {
  return {
    bots: new Set(preview.bots.filter((bot) => !bot.alreadyImported && !bot.offered).map((bot) => bot.key)),
    skills: new Set(preview.skills.filter((skill) => !skill.alreadyImported && !skill.offered).map((skill) => skill.slug)),
    routines: new Set(preview.routines.filter((routine) => !routine.alreadyImported && routine.enabledInSource).map((routine) => routine.key)),
    rooms: new Set(),
    mcpServers: new Set((preview.mcpServers ?? []).filter((server) => !server.alreadyAdded).map((server) => server.name)),
  };
}

export const selectedCount = (selection: Selection) =>
  selection.bots.size + selection.skills.size + selection.routines.size + selection.rooms.size + selection.mcpServers.size;

/** The engines a bot can pick: its own source engine first when the shared list lacks it. */
export function engineChoicesFor(bot: GrokPreview["bots"][number], engines: GrokPreview["engines"]): GrokPreview["engines"] {
  const own = bot.engineId && !engines.some((engine) => engine.id === bot.engineId) ? [{ id: bot.engineId, label: bot.engine, paid: false }] : [];
  return [...own, ...engines];
}

/** Skipped items, counted by reason, so 44 built-in skills read as one line. */
export function skippedByReason(skipped: GrokPreview["skipped"]): Array<{ reason: string; names: string[] }> {
  const groups = new Map<string, string[]>();
  for (const item of skipped) groups.set(item.reason, [...(groups.get(item.reason) ?? []), item.name]);
  return [...groups].map(([reason, names]) => ({ reason, names }));
}

/** Only the engines the person changed, for bots being imported. */
export function engineOverrides(preview: GrokPreview, choice: Record<string, string>, selection: Selection): Record<string, string> {
  const suggested = new Map(preview.bots.map((bot) => [bot.key, bot.engineId]));
  return Object.fromEntries(Object.entries(choice).filter(([key, id]) => selection.bots.has(key) && id && id !== suggested.get(key)));
}

function EnginePicker({ bot, engines, value, disabled, onChange }: {
  bot: GrokPreview["bots"][number];
  engines: GrokPreview["engines"];
  value: string;
  disabled: boolean;
  onChange: (id: string) => void;
}) {
  const choices = engineChoicesFor(bot, engines);
  if (!choices.length) return <div className="mt-1 text-[11.5px] text-warning">{t("grokImport.engine.none")}</div>;
  return (
    <label className="mt-1 flex items-center gap-1.5 text-[11.5px] text-ink-secondary">
      {t("grokImport.engine.label")}
      <select
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        aria-label={t("grokImport.engine.aria", { name: bot.name })}
        className="rounded-md bg-raised px-1.5 py-0.5 text-[11.5px] text-ink focus:outline-none"
      >
        {!value && <option value="">{t("grokImport.engine.pick")}</option>}
        {choices.map((engine) => <option key={engine.id} value={engine.id}>{engine.label}</option>)}
      </select>
    </label>
  );
}

const alreadyAll = (result: GrokApplyResult) =>
  result.alreadyImported.bots.length + result.alreadyImported.skills + result.alreadyImported.routines + result.alreadyImported.playbooks +
  result.alreadyImported.memoryFiles + result.alreadyImported.rooms + (result.alreadyImported.mcpServers?.length ?? 0);

const APP_STATUS_KEY: Record<AppStatus, LocaleKey> = {
  ready: "grokImport.apps.status.ready",
  "coming-soon": "grokImport.apps.status.comingSoon",
  "not-in-nexus": "grokImport.apps.status.notInNexus",
};
const APP_ROW_KEY: Record<AppStatus, LocaleKey> = {
  ready: "grokImport.apps.row.ready",
  "coming-soon": "grokImport.apps.row.comingSoon",
  "not-in-nexus": "grokImport.apps.row.notInNexus",
};

/** "Slack (coming to Nexus), Supabase (not in Nexus yet)" for a bot's row. */
export const botAppsLine = (apps: GrokPreview["bots"][number]["apps"]) =>
  apps.map((app) => `${app.label} (${t(APP_STATUS_KEY[app.status])})`).join(", ");

/** One line per app: how to connect it, or that Nexus cannot yet. */
export const appRow = (app: Pick<GrokApp, "label" | "status">) => t(APP_ROW_KEY[app.status], { app: app.label });

function AppRows({ apps }: { apps: GrokApp[] }) {
  return (
    <ul className="mt-2 space-y-1">
      {apps.map((app) => (
        <li key={app.slug}>
          <span className="text-ink">{appRow(app)}</span>
          {app.bots.length > 0 && <span className="block text-[11.5px]">{t("grokImport.usedBy", { names: app.bots.join(", ") })}</span>}
        </li>
      ))}
    </ul>
  );
}

export const formatKb = (bytes: number) => `${Math.max(1, Math.round(bytes / 1024))} KB`;
export const formatSize = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : formatKb(bytes));

/** History rows for the bots this import will give history to: the ones
 * ticked now and the ones brought over before. */
export function historyRows(preview: GrokPreview, selection: Selection): HistoryPreview["bots"] {
  const lands = new Set(preview.bots.filter((bot) => bot.alreadyImported || selection.bots.has(bot.key)).map((bot) => bot.key));
  return (preview.history?.bots ?? []).filter((row) => lands.has(row.key));
}

/** The result lines for a history import, in the order they read. */
export function historyResultLines(history: HistoryResult, source: SourceId = "grokbot"): string[] {
  const lines: string[] = [];
  const first = [
    history.threads ? t("grokImport.history.done", { threads: history.threads, messages: history.messages }) : "",
    history.files.tooLarge ? t("grokImport.history.tooLarge", { count: history.files.tooLarge }) : "",
  ].filter(Boolean).join(" ");
  if (first) lines.push(first);
  if (history.files.unsupported) lines.push(t("grokImport.history.unsupported", { count: history.files.unsupported }));
  if (history.files.missing) lines.push(t("grokImport.history.missing", { count: history.files.missing }));
  if (history.alreadyImported) lines.push(t("grokImport.history.alreadyDone", { count: history.alreadyImported }));
  if (history.unreadable.length) lines.push(t("grokImport.history.unreadableDone", { names: history.unreadable.join(", ") }));
  if (history.threads) lines.push(t(sourceKey(source, "history.where")));
  return lines;
}

const emptySelection = (): Selection => ({ bots: new Set(), skills: new Set(), routines: new Set(), rooms: new Set(), mcpServers: new Set() });

export function HarnessImport({ onOpenTeam }: {
  /** The import finished and the person wants to see the bots. */
  onOpenTeam: (result: { name: string; members: number; botId?: string }) => void;
}) {
  const { dispatch } = useStore();
  const [source, setSource] = useState<SourceId>("hermes");
  const [sources, setSources] = useState<ImportSource[]>([]);
  const [path, setPath] = useState("");
  const [preview, setPreview] = useState<GrokPreview | null>(null);
  const [previewPath, setPreviewPath] = useState("");
  const [selection, setSelection] = useState<Selection>(emptySelection);
  const [engineChoice, setEngineChoice] = useState<Record<string, string>>({});
  const [withMemory, setWithMemory] = useState(true);
  const [skillsOn, setSkillsOn] = useState(false);
  const [withHistory, setWithHistory] = useState(false);
  const [busy, setBusy] = useState<"preview" | "history" | "import" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<GrokApplyResult | null>(null);
  const canBrowse = Boolean(window.ogb?.pickImportFolder);
  const k = (key: string) => sourceKey(source, key);
  const found = sources.find((entry) => entry.id === source)?.found[0];

  useEffect(() => {
    let live = true;
    api<{ sources: ImportSource[] }>("/api/harness-import/sources")
      .then((listed) => live && setSources(listed.sources))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const chooseSource = (next: SourceId) => {
    if (next === source || busy) return;
    setSource(next);
    setPreview(null);
    setResult(null);
    setError(null);
    setPath("");
    setSelection(emptySelection());
  };

  const runPreview = async (target = path) => {
    const folder = target.trim();
    if (!folder) return;
    setBusy("preview");
    setError(null);
    setResult(null);
    try {
      const next = await api<GrokPreview>(`/api/harness-import/${source}/preview`, {
        method: "POST",
        body: JSON.stringify({ path: folder }),
      });
      setPreview(next);
      setPreviewPath(folder);
      setSelection(initialSelection(next));
      setEngineChoice({});
      setWithHistory(false);
    } catch (cause) {
      setPreview(null);
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  // History is read only when asked for: ticking the box fetches its counts.
  const toggleHistory = async (on: boolean) => {
    setWithHistory(on);
    if (!on || !preview || preview.history?.requested) return;
    setBusy("history");
    setError(null);
    try {
      const next = await api<GrokPreview>(`/api/harness-import/${source}/preview`, {
        method: "POST",
        body: JSON.stringify({ path: previewPath, history: true }),
      });
      setPreview((current) => (current ? { ...current, history: next.history } : current));
    } catch (cause) {
      setWithHistory(false);
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const browse = async () => {
    const chosen = await window.ogb?.pickImportFolder?.();
    if (!chosen) return;
    setPath(chosen);
    await runPreview(chosen);
  };

  const runImport = async () => {
    if (!preview || (!selectedCount(selection) && !withHistory)) return;
    setBusy("import");
    setError(null);
    try {
      const done = await api<GrokApplyResult>(`/api/harness-import/${source}/apply`, {
        method: "POST",
        body: JSON.stringify({
          path: previewPath,
          selection: {
            bots: [...selection.bots],
            skills: [...selection.skills],
            routines: [...selection.routines],
            rooms: [...selection.rooms],
            mcpServers: [...selection.mcpServers],
            engines: engineOverrides(preview, engineChoice, selection),
            memory: withMemory,
            skillsOn,
            history: withHistory,
          },
        }),
      });
      for (const bot of done.bots ?? []) dispatch({ type: "botPatched", bot });
      for (const routine of done.routines ?? []) dispatch({ type: "routinePatched", routine });
      setResult(done);
      setPreview(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const toggle = (group: GroupKey, key: string) => setSelection((current) => {
    const next = new Set(current[group]);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return { ...current, [group]: next };
  });
  const setGroup = (group: GroupKey, keys: string[]) => setSelection((current) => ({ ...current, [group]: new Set(keys) }));

  const reset = () => {
    setResult(null);
    setPreview(null);
    setPath("");
    setError(null);
  };

  return (
    <section className="mt-6 rounded-2xl border border-hairline/50 bg-card px-4 py-4 sm:px-5" aria-labelledby="harness-import-title">
      <div role="radiogroup" aria-label={t("harnessImport.source.label")} className="mb-3 flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-[12px] text-ink-secondary">{t("harnessImport.source.label")}</span>
        {(sources.length ? sources : [{ id: "hermes", label: "Hermes", found: [] }, { id: "grokbot", label: "Grok Bot", found: [] }, { id: "cli-skills", label: "Command-line tools", found: [] }] as ImportSource[]).map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="radio"
            aria-checked={source === entry.id}
            disabled={busy !== null}
            onClick={() => chooseSource(entry.id)}
            className={cn(
              "rounded-full px-3 py-1 text-[12.5px]",
              source === entry.id ? "bg-accent text-white" : "bg-raised text-ink hover:bg-raised-hover",
            )}
          >
            {entry.label}
          </button>
        ))}
      </div>
      <div id="harness-import-title" className="text-[14px] font-medium text-ink">{t(k("title"))}</div>
      <p className="mt-1 max-w-3xl text-[12.5px] leading-relaxed text-ink-secondary">{t(k("desc"))}</p>
      {!result && found && (source === "hermes" || source === "cli-skills") && (
        <p className="mt-2 text-[12px] text-ink-secondary">
          {source === "hermes"
            ? t("harnessImport.source.foundHermes", { count: found.bots, path: found.root })
            : t("harnessImport.source.foundCliSkills", { count: found.skills ?? 0, path: found.root })}{" "}
          <button type="button" disabled={busy !== null} onClick={() => { setPath(found.root); void runPreview(found.root); }} className="text-accent hover:underline disabled:opacity-40">
            {t("harnessImport.source.useFound")}
          </button>
        </p>
      )}

      {!result && (
        <div className="mt-4 flex flex-col gap-2 sm:flex-row">
          <input
            value={path}
            onChange={(event) => setPath(event.target.value)}
            onKeyDown={(event) => event.key === "Enter" && void runPreview()}
            placeholder={t(k("pathPlaceholder"))}
            aria-label={t(k("pathLabel"))}
            disabled={busy !== null}
            className="min-w-0 flex-1 rounded-xl bg-raised/80 px-3 py-2.5 font-mono text-[12.5px] text-ink placeholder:text-ink-secondary focus:outline-none"
          />
          {canBrowse && (
            <button
              type="button"
              onClick={() => void browse()}
              disabled={busy !== null}
              className="flex items-center justify-center gap-1.5 rounded-full bg-raised px-4 py-2.5 text-[13px] text-ink hover:bg-raised-hover disabled:opacity-40"
            >
              <FolderOpen size={14} />
              {t("grokImport.browse")}
            </button>
          )}
          <button
            type="button"
            onClick={() => void runPreview()}
            disabled={!path.trim() || busy !== null}
            className="flex items-center justify-center gap-1.5 rounded-full bg-accent px-4 py-2.5 text-[13px] font-medium text-white hover:bg-accent/90 disabled:opacity-40"
          >
            {busy === "preview" ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}
            {busy === "preview" ? t("grokImport.reading") : t("grokImport.preview")}
          </button>
        </div>
      )}

      {error && <div role="alert" className="mt-3 rounded-lg bg-danger/10 px-3 py-2 text-[12.5px] text-danger">{error}</div>}

      {preview && (
        <div className="mt-5">
          <p role="status" className="text-[12.5px] text-ink">
            {t("grokImport.summary", {
              bots: preview.counts.bots,
              skills: preview.counts.skills,
              routines: preview.counts.routines,
              playbooks: preview.counts.playbooks,
            })}
          </p>

          {preview.counts.memoryBots > 0 && (
            <label className="mt-3 flex items-start gap-2 text-[12.5px] text-ink">
              <input
                type="checkbox"
                className="mt-0.5 accent-accent"
                checked={withMemory}
                disabled={busy !== null}
                onChange={(event) => setWithMemory(event.target.checked)}
              />
              <span>
                {t("grokImport.memory.toggle", { count: preview.counts.memoryBots })}
                <span className="block text-[11.5px] text-ink-secondary">{t(k("memory.desc"))}</span>
              </span>
            </label>
          )}

          {preview.counts.skills > 0 && (
            <label className="mt-2 flex items-start gap-2 text-[12.5px] text-ink">
              <input
                type="checkbox"
                className="mt-0.5 accent-accent"
                checked={skillsOn}
                disabled={busy !== null}
                onChange={(event) => setSkillsOn(event.target.checked)}
              />
              <span>
                {t("grokImport.skillsOn.toggle")}
                <span className="block text-[11.5px] text-ink-secondary">{t(k("skillsOn.desc"))}</span>
              </span>
            </label>
          )}

          {(preview.history?.available ?? 0) > 0 && (
            <label className="mt-2 flex items-start gap-2 text-[12.5px] text-ink">
              <input
                type="checkbox"
                className="mt-0.5 accent-accent"
                checked={withHistory}
                disabled={busy !== null}
                onChange={(event) => void toggleHistory(event.target.checked)}
              />
              <span>
                {t("grokImport.history.toggle", { count: preview.history!.available })}
                <span className="block text-[11.5px] text-ink-secondary">{t(k("history.desc"))}</span>
              </span>
            </label>
          )}

          {preview.secrets.length > 0 && (
            <div className="mt-3 rounded-xl bg-warning/10 px-3 py-3 text-[12px] text-ink">
              <div className="flex items-center gap-1.5 font-medium">
                <AlertTriangle size={14} className="text-warning" />
                {t("grokImport.secrets.title", { count: preview.counts.secrets })}
              </div>
              <p className="mt-1 leading-relaxed text-ink-secondary">{t("grokImport.secrets.desc")}</p>
              <ul className="mt-2 space-y-0.5 font-mono text-[11.5px] text-ink-secondary">
                {preview.secrets.map((secret, index) => (
                  <li key={index}>{t("grokImport.secrets.row", { envVar: secret.envVar, masked: secret.masked, item: secret.item })}</li>
                ))}
              </ul>
            </div>
          )}

          {preview.personalDetails.length > 0 && (
            <div className="mt-3 rounded-xl bg-raised/40 px-3 py-3 text-[12px]">
              <div className="font-medium text-ink">{t("grokImport.personal.title")}</div>
              <p className="mt-1 leading-relaxed text-ink-secondary">{t("grokImport.personal.desc")}</p>
              <p className="mt-1 text-ink-secondary">{[...new Set(preview.personalDetails.map((item) => item.item))].join(", ")}</p>
            </div>
          )}

          <Group
            title={t("grokImport.group.bots")}
            keys={preview.bots.filter((bot) => !bot.alreadyImported).map((bot) => bot.key)}
            selected={selection.bots}
            disabled={busy !== null}
            onSet={(keys) => setGroup("bots", keys)}
          >
            {preview.bots.map((bot) => (
              <Row
                key={bot.key}
                name={bot.name}
                checked={selection.bots.has(bot.key)}
                already={bot.alreadyImported}
                disabled={busy !== null}
                onToggle={() => toggle("bots", bot.key)}
                badges={[
                  ...(bot.chiefOfStaff ? [t("grokImport.chief")] : []),
                  ...(bot.mergesInto ? [t("grokImport.mergesInto", { name: bot.mergesInto })] : []),
                  ...(bot.offered ? [bot.offered] : []),
                  ...(bot.secrets ? [t("grokImport.hasSecret")] : []),
                  ...(bot.personalDetails ? [t("grokImport.hasPersonal")] : []),
                ]}
                detail={[
                  bot.title,
                  withMemory && bot.memory.files ? t("grokImport.memory.row", { files: bot.memory.files, size: formatKb(bot.memory.bytes) }) : "",
                  bot.apps.length ? t("grokImport.apps.botRow", { list: botAppsLine(bot.apps) }) : "",
                ].filter(Boolean).join(" · ")}
                extra={!bot.alreadyImported && !bot.mergesInto && (
                  <EnginePicker
                    bot={bot}
                    engines={preview.engines}
                    value={engineChoice[bot.key] ?? bot.engineId ?? ""}
                    disabled={busy !== null}
                    onChange={(id) => setEngineChoice((current) => ({ ...current, [bot.key]: id }))}
                  />
                )}
              />
            ))}
          </Group>

          <Group
            title={t("grokImport.group.skills")}
            keys={preview.skills.filter((skill) => !skill.alreadyImported).map((skill) => skill.slug)}
            selected={selection.skills}
            disabled={busy !== null}
            onSet={(keys) => setGroup("skills", keys)}
          >
            {preview.skills.map((skill) => (
              <Row
                key={skill.slug}
                name={skill.slug}
                checked={selection.skills.has(skill.slug)}
                already={skill.alreadyImported}
                disabled={busy !== null}
                onToggle={() => toggle("skills", skill.slug)}
                badges={[...(skill.offered ? [skill.offered] : []), ...(skill.secrets ? [t("grokImport.hasSecret")] : [])]}
                detail={[skill.description, skill.owners.length ? t("grokImport.usedBy", { names: skill.owners.join(", ") }) : ""].filter(Boolean).join(" ")}
              />
            ))}
          </Group>

          <Group
            title={t("grokImport.group.routines")}
            keys={preview.routines.filter((routine) => !routine.alreadyImported).map((routine) => routine.key)}
            selected={selection.routines}
            disabled={busy !== null}
            onSet={(keys) => setGroup("routines", keys)}
          >
            {preview.routines.map((routine) => (
              <Row
                key={routine.key}
                name={routine.name}
                checked={selection.routines.has(routine.key)}
                already={routine.alreadyImported}
                disabled={busy !== null}
                onToggle={() => toggle("routines", routine.key)}
                badges={[
                  ...(routine.kind === "playbook" ? [t("grokImport.eventJob")] : []),
                  ...(!routine.enabledInSource ? [t(k("offInSource"))] : []),
                  ...(routine.secrets ? [t("grokImport.hasSecret")] : []),
                ]}
                detail={[t("grokImport.routineOf", { bot: routine.botName, schedule: routine.schedule }), routine.untrusted ? t("grokImport.untrusted") : ""].filter(Boolean).join(" ")}
              />
            ))}
          </Group>

          {preview.rooms.length > 0 && (
            <Group
              title={t("grokImport.group.rooms")}
              keys={preview.rooms.filter((room) => !room.alreadyImported).map((room) => room.key)}
              selected={selection.rooms}
              disabled={busy !== null}
              onSet={(keys) => setGroup("rooms", keys)}
            >
              {preview.rooms.map((room) => (
                <Row
                  key={room.key}
                  name={room.name}
                  checked={selection.rooms.has(room.key)}
                  already={room.alreadyImported}
                  disabled={busy !== null}
                  onToggle={() => toggle("rooms", room.key)}
                  badges={[room.offered]}
                  detail={t("grokImport.roomMembers", { names: room.members.join(", ") })}
                />
              ))}
            </Group>
          )}

          {(preview.mcpServers ?? []).length > 0 && (
            <Group
              title={t("harnessImport.group.mcpServers")}
              keys={preview.mcpServers!.filter((server) => !server.alreadyAdded).map((server) => server.name)}
              selected={selection.mcpServers}
              disabled={busy !== null}
              onSet={(keys) => setGroup("mcpServers", keys)}
            >
              {preview.mcpServers!.map((server) => (
                <Row
                  key={server.name}
                  name={server.name}
                  checked={selection.mcpServers.has(server.name)}
                  already={Boolean(server.alreadyAdded)}
                  disabled={busy !== null}
                  onToggle={() => toggle("mcpServers", server.name)}
                  badges={[
                    server.transport,
                    ...(server.alreadyAdded && server.alreadyAdded !== server.name ? [t("harnessImport.mcp.already", { name: server.alreadyAdded })] : []),
                    ...(!server.enabledInSource ? [t("harnessImport.mcp.offInSource")] : []),
                  ]}
                  detail={[
                    server.target,
                    server.envVars.length ? t("harnessImport.mcp.secrets", { list: server.envVars.map((name) => `\${${name}}`).join(", ") }) : "",
                    server.bots.length ? t("harnessImport.mcp.usedBy", { names: server.bots.join(", ") }) : "",
                  ].filter(Boolean).join(" · ")}
                />
              ))}
            </Group>
          )}
          {(preview.mcpServers ?? []).length > 0 && <p className="mt-1 text-[11.5px] text-ink-secondary">{t("harnessImport.mcp.desc")}</p>}

          {preview.bots.some((bot) => bot.notes?.length) && (
            <details className="mt-4 text-[12px] text-ink-secondary">
              <summary className="cursor-pointer text-ink">
                {t("harnessImport.notes.title", { count: preview.bots.reduce((sum, bot) => sum + (bot.notes?.length ?? 0), 0) })}
              </summary>
              <p className="mt-1">{t("harnessImport.notes.desc")}</p>
              <ul className="mt-2 space-y-1">
                {preview.bots.flatMap((bot) => (bot.notes ?? []).map((note) => (
                  <li key={`${bot.key}:${note}`}><span className="text-ink">{bot.name}</span>: {note}</li>
                )))}
              </ul>
            </details>
          )}

          {withHistory && (
            <HistorySection history={preview.history} rows={historyRows(preview, selection)} reading={busy === "history"} />
          )}

          {preview.apps.length > 0 && (
            <div className="mt-4 rounded-xl bg-raised/40 px-3 py-3 text-[12px] text-ink-secondary">
              <div className="font-medium text-ink">{t("grokImport.apps.title")}</div>
              <p className="mt-1 leading-relaxed">{t("grokImport.apps.desc")}</p>
              <AppRows apps={preview.apps} />
            </div>
          )}

          {preview.skipped.length > 0 && (
            <details className="mt-4 text-[12px] text-ink-secondary">
              <summary className="cursor-pointer text-ink">{t("grokImport.skipped.title", { count: preview.skipped.length })}</summary>
              <ul className="mt-2 space-y-1">
                {skippedByReason(preview.skipped).map((group) => (
                  <li key={group.reason}>
                    <span className="text-ink">{group.reason}</span> ({group.names.length}): {group.names.join(", ")}
                  </li>
                ))}
              </ul>
            </details>
          )}

          {preview.limits.length > 0 && (
            <div className="mt-3 text-[12px] text-ink-secondary">
              <div className="text-ink">{t("grokImport.limits.title")}</div>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">
                {preview.limits.map((limit) => <li key={limit}>{limit}</li>)}
              </ul>
            </div>
          )}

          <div className="mt-4 flex justify-end">
            <button
              type="button"
              disabled={busy !== null || (selectedCount(selection) === 0 && !withHistory)}
              onClick={() => void runImport()}
              className="flex items-center gap-1.5 rounded-full bg-accent px-4 py-2.5 text-[13px] font-medium text-white hover:bg-accent/90 disabled:opacity-40"
            >
              {busy === "import" ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              {busy === "import" ? t("grokImport.importing") : t("grokImport.import", { count: selectedCount(selection) })}
            </button>
          </div>
          {busy === "import" && withHistory && (
            <p role="status" className="mt-2 text-right text-[12px] text-ink-secondary">{t("grokImport.importingHistory")}</p>
          )}
        </div>
      )}

      {result && <ResultSummary result={result} source={source} label={sources.find((entry) => entry.id === source)?.label ?? source} onOpenTeam={onOpenTeam} onAgain={reset} />}
    </section>
  );
}

function HistorySection({ history, rows, reading }: {
  history: HistoryPreview | undefined;
  rows: HistoryPreview["bots"];
  reading: boolean;
}) {
  if (reading || !history?.requested) {
    return (
      <div role="status" className="mt-4 flex items-center gap-1.5 text-[12px] text-ink-secondary">
        <Loader2 size={13} className="animate-spin" />
        {t("grokImport.history.reading")}
      </div>
    );
  }
  const sum = (pick: (row: HistoryPreview["bots"][number]) => number) => rows.reduce((total, row) => total + pick(row), 0);
  return (
    <div className="mt-4">
      <div className="mb-1.5 text-[12px] font-medium text-ink-secondary">{t("grokImport.history.title")}</div>
      <p className="text-[12px] text-ink">
        {t("grokImport.history.totals", {
          threads: sum((row) => row.threads),
          messages: sum((row) => row.messages),
          copied: sum((row) => row.files.copied),
          copiedSize: formatSize(sum((row) => row.files.copiedBytes)),
          skipped: sum((row) => row.files.skipped),
          skippedSize: formatSize(sum((row) => row.files.skippedBytes)),
        })}
      </p>
      <p className="mt-0.5 text-[11.5px] text-ink-secondary">{t("grokImport.history.budget", { size: formatSize(history.budgetBytes) })}</p>
      <ul className="mt-2 max-h-72 divide-y divide-hairline/30 overflow-y-auto rounded-xl border border-hairline/40">
        {rows.map((row) => (
          <li key={row.key} className="px-3 py-2">
            <div className="text-[13px] font-medium text-ink">{row.name}</div>
            <div className="mt-0.5 text-[11.5px] text-ink-secondary">
              {row.unreadable
                ? t("grokImport.history.unreadable")
                : [
                  t("grokImport.history.row", {
                    threads: row.threads,
                    messages: row.messages,
                    copied: row.files.copied,
                    copiedSize: formatSize(row.files.copiedBytes),
                    skipped: row.files.skipped,
                    skippedSize: formatSize(row.files.skippedBytes),
                  }),
                  row.alreadyImported ? t("grokImport.history.rowAlready", { count: row.alreadyImported }) : "",
                ].filter(Boolean).join(" · ")}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Group({ title, keys, selected, disabled, onSet, children }: {
  title: string;
  keys: string[];
  selected: Set<string>;
  disabled: boolean;
  onSet: (keys: string[]) => void;
  children: React.ReactNode;
}) {
  return (
    <div className="mt-4">
      <div className="mb-1.5 flex items-center justify-between">
        <div className="text-[12px] font-medium text-ink-secondary">{title} ({selected.size})</div>
        {keys.length > 0 && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onSet(selected.size === keys.length ? [] : keys)}
            className="text-[11.5px] text-accent hover:underline disabled:opacity-40"
          >
            {selected.size === keys.length ? t("grokImport.selectNone") : t("grokImport.selectAll")}
          </button>
        )}
      </div>
      <ul className="max-h-72 divide-y divide-hairline/30 overflow-y-auto rounded-xl border border-hairline/40">{children}</ul>
    </div>
  );
}

function Row({ name, checked, already, disabled, onToggle, badges, detail, extra }: {
  name: string;
  checked: boolean;
  already: boolean;
  disabled: boolean;
  onToggle: () => void;
  badges: string[];
  detail?: string;
  extra?: ReactNode;
}) {
  return (
    <li className={cn("flex items-start gap-3 px-3 py-2.5", already && "opacity-70")}>
      <input
        type="checkbox"
        className="mt-1 accent-accent"
        disabled={already || disabled}
        checked={!already && checked}
        onChange={onToggle}
        aria-label={t("grokImport.selectAria", { name })}
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={cn(FULL_NAME_CLASS, "text-[13px] font-medium text-ink")} data-mcp-name>{name}</span>
          {already && <span className="rounded-full bg-success/10 px-2 py-0.5 text-[10.5px] text-success">{t("grokImport.alreadyImported")}</span>}
          {badges.map((badge) => (
            <span key={badge} className="rounded-full bg-raised px-2 py-0.5 text-[10.5px] text-ink-secondary">{badge}</span>
          ))}
        </div>
        {detail && <div className="mt-0.5 line-clamp-2 text-[11.5px] text-ink-secondary">{detail}</div>}
        {extra}
      </div>
    </li>
  );
}

function ResultSummary({ result, source, label, onOpenTeam, onAgain }: {
  result: GrokApplyResult;
  source: SourceId;
  label: string;
  onOpenTeam: (result: { name: string; members: number; botId?: string }) => void;
  onAgain: () => void;
}) {
  const created = result.created;
  const history = result.history && "threads" in result.history ? result.history : null;
  const historyError = result.history && "error" in result.history ? result.history.error : null;
  const addedItems = created.bots.length + created.skills + created.routines + created.playbooks + created.memoryFiles + created.rooms +
    (created.mcpServers?.length ?? 0) > 0;
  const addedAnything = addedItems || Boolean(history?.threads);
  const attention = result.needsAttention;
  return (
    <div className="mt-5" role="status">
      <div className="flex items-center gap-1.5 text-[14px] font-medium text-ink">
        <CheckCircle2 size={16} className="text-success" />
        {t(sourceKey(source, "done.title"))}
      </div>
      {(addedItems || !addedAnything) && (
        <p className="mt-1 text-[12.5px] text-ink">
          {addedItems
            ? t("grokImport.done.created", { bots: created.bots.length, skills: created.skills, routines: created.routines, playbooks: created.playbooks })
            : t("grokImport.nothingNew")}
        </p>
      )}
      {history && historyResultLines(history, source).map((line) => <p key={line} className="mt-1 text-[12px] text-ink-secondary">{line}</p>)}
      {historyError && <p role="alert" className="mt-1 text-[12px] text-danger">{historyError}</p>}
      {created.rooms > 0 && <p className="mt-1 text-[12px] text-ink-secondary">{t("grokImport.done.rooms", { count: created.rooms })}</p>}
      {(created.mcpServers?.length ?? 0) > 0 && <p className="mt-1 text-[12px] text-ink-secondary">{t("harnessImport.done.mcp", { count: created.mcpServers!.length })}</p>}
      {created.memoryFiles > 0 && <p className="mt-1 text-[12px] text-ink-secondary">{t("grokImport.done.memory", { count: created.memoryFiles })}</p>}
      {alreadyAll(result) > 0 && addedAnything && <p className="mt-1 text-[12px] text-ink-secondary">{t("grokImport.done.already", { count: alreadyAll(result) })}</p>}
      {result.section && <p className="mt-1 text-[12px] text-ink-secondary">{t("grokImport.done.section", { section: result.section })}</p>}
      {result.mergedChief && <p className="mt-1 text-[12px] text-ink-secondary">{t(sourceKey(source, "done.merged"), { name: result.mergedChief })}</p>}

      {addedAnything && (
        <div className="mt-4 rounded-xl bg-raised/40 px-3 py-3 text-[12px] text-ink-secondary">
          <div className="font-medium text-ink">{t("grokImport.attention.title")}</div>
          <ul className="mt-2 list-disc space-y-2 pl-5">
            {attention.envVars.length > 0 && (
              <li>
                {t("grokImport.attention.envVars")}
                <ul className="mt-1 space-y-0.5 font-mono text-[11.5px]">
                  {attention.envVars.map((entry) => (
                    <li key={entry.envVar}>{t("grokImport.attention.envVarRow", { envVar: entry.envVar, usedBy: entry.usedBy.join(", ") })}</li>
                  ))}
                </ul>
              </li>
            )}
            {attention.pausedRoutines > 0 && <li>{t("grokImport.attention.paused", { count: attention.pausedRoutines })}</li>}
            {attention.skillsOff > 0 && <li>{t("grokImport.attention.skillsOff", { count: attention.skillsOff })}</li>}
            {attention.untrustedRoutines.length > 0 && <li>{t("grokImport.attention.untrusted")} {attention.untrustedRoutines.join("; ")}</li>}
            {attention.playbookTriggers.length > 0 && <li>{t("grokImport.attention.playbooks")} {attention.playbookTriggers.join("; ")}</li>}
            {attention.engines.length > 0 && (
              <li>{t("grokImport.attention.engines", { list: attention.engines.map((entry) => (entry.engine ? `${entry.bot} (${entry.engine})` : entry.bot)).join(", ") })}</li>
            )}
            {attention.personalDetails.length > 0 && <li>{t("grokImport.attention.personal", { items: attention.personalDetails.join(", ") })}</li>}
            {(attention.notes?.length ?? 0) > 0 && (
              <li>
                {t("harnessImport.attention.notes")}
                <ul className="mt-1 space-y-0.5">
                  {attention.notes!.map((note) => <li key={note}>{note}</li>)}
                </ul>
              </li>
            )}
          </ul>
        </div>
      )}

      {result.apps.length > 0 && (
        <div className="mt-3 rounded-xl bg-raised/40 px-3 py-3 text-[12px] text-ink-secondary">
          <div className="font-medium text-ink">{t("grokImport.apps.doneTitle")}</div>
          <p className="mt-1 leading-relaxed">{t("grokImport.apps.desc")}</p>
          <AppRows apps={result.apps} />
        </div>
      )}

      {result.skipped.length > 0 && (
        <details className="mt-3 text-[12px] text-ink-secondary">
          <summary className="cursor-pointer text-ink">{t("grokImport.skipped.title", { count: result.skipped.length })}</summary>
          <ul className="mt-2 space-y-0.5">
            {result.skipped.map((item, index) => <li key={index}>{item.name}: {item.reason}</li>)}
          </ul>
        </details>
      )}

      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onAgain} className="rounded-full bg-raised px-4 py-2.5 text-[13px] text-ink hover:bg-raised-hover">
          {t("grokImport.again")}
        </button>
        {created.bots.length > 0 && (
          <button
            type="button"
            onClick={() => onOpenTeam({ name: result.section ?? label, members: created.bots.length, botId: created.bots[0]?.id })}
            className="rounded-full bg-accent px-4 py-2.5 text-[13px] font-medium text-white hover:bg-accent/90"
          >
            {t("grokImport.openTeam")}
          </button>
        )}
      </div>
    </div>
  );
}
