// Memory: what this bot remembers, in three parts.
//   1. Memory, saved to Nexus: what the bot remembers about the person and
//      their work lives in the person's Nexus account (server/nexus-memory),
//      on every device. Search, edit and forget here. When the bot's memory
//      cannot go to Nexus (not connected, turned off, HIPAA, the Personal
//      Bot), it says plainly that it stays on this computer, never an error.
//   2. Workspace knowledge (PAW): which PAW layers the bot loads and how
//      fresh they are; Open PAW, and Suggest a change for locked layers (the
//      owner approves, docs/chibitek/paw.md).
//   3. Advanced: the local MEMORY.md, now the bot's offline copy that syncs
//      to Nexus. The folder, the load meter, the editor, topic files and the
//      change journal live here, out of a non-technical person's way.
//
// Fetched when the section becomes active, not on mount: settings opens
// for every bot and most visits never look at memory. The dialog keeps this
// mounted while hidden so an unsaved draft survives a visit elsewhere.
import { BookOpen, Check, ChevronRight, Cloud, FileText, FolderOpen, HardDrive, Lock, Pencil, RotateCcw, Search, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import {
  accountText,
  ago,
  editBotMemory,
  fetchBotMemories,
  fetchBotMemoryOverview,
  fetchPawSuggestable,
  forgetBotMemory,
  layerDetail,
  layerLabel,
  memoryStateText,
  openPaw,
  suggestPawChange,
  type BotMemoryItem,
  type BotMemoryOverview,
  type PawBotView,
  type PawSuggestable,
} from "@/lib/bot-memory";
import {
  MEMORY_INDEX,
  capacityStatus,
  deleteMemoryDoc,
  fetchMemoryDoc,
  fetchMemoryJournal,
  fetchMemoryOverview,
  fileManagerLabel,
  formatBytes,
  journalSource,
  journalSummary,
  openMemoryLocation,
  relativeTime,
  revertMemoryChange,
  saveMemoryDoc,
  topicFileName,
  type MemoryCapacity,
  type MemoryFileInfo,
  type MemoryJournalRow,
  type MemoryOverview,
} from "@/lib/memory";
import { shortPath } from "@/lib/short-path";
import { useStore, type Bot } from "@/state/store";
import { useDesktopCapabilities } from "../DesktopCapabilities";
import { inputCls } from "./field";

const buttonCls = "rounded-lg bg-control px-3 py-1.5 text-[13px] text-ink hover:bg-raised-hover disabled:opacity-50";
const quietButtonCls = "rounded-md px-2 py-1 text-[12.5px] text-ink-secondary hover:bg-control hover:text-ink disabled:opacity-50";

interface Editing {
  path: string;
  text: string;
  /** sha256 the server reported when the text was loaded; sent back on save. */
  hash: string;
  dirty: boolean;
  readOnly: boolean;
}

interface Conflict {
  path: string;
  /** What is on disk now — the bot's version. */
  current: string;
  currentHash: string;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function MemorySection({ bot, active = true }: { bot: Bot; active?: boolean }) {
  const { dispatch } = useStore();
  const [overview, setOverview] = useState<BotMemoryOverview | null>(null);
  const [overviewError, setOverviewError] = useState(false);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    setOverviewError(false);
    fetchBotMemoryOverview(bot.id)
      .then((next) => { if (!cancelled) setOverview(next); })
      .catch(() => { if (!cancelled) setOverviewError(true); });
    return () => { cancelled = true; };
  }, [active, bot.id]);

  return (
    <div className="flex flex-col gap-4">
      <NexusMemoryCard
        botId={bot.id}
        botName={bot.name}
        overview={overview}
        loadFailed={overviewError}
        active={active}
        onOpenSettings={(section) => dispatch({ type: "toggleAppSettings", open: true, section })}
      />
      {overview && <PawKnowledgeCard paw={overview.paw} botName={bot.name} personal={bot.personal === true || overview.nexus.scope === "personal"} />}
      <details className="group rounded-xl bg-card">
        <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-[13px] text-ink-secondary hover:text-ink">
          <ChevronRight size={14} className="transition-transform group-open:rotate-90" />
          <HardDrive size={14} />
          <span>{t("botMemory.advanced.summary")}</span>
        </summary>
        <div className="px-4 pb-4">
          <p className="mb-3 text-[12.5px] leading-relaxed text-ink-secondary">
            {overview?.nexus.state === "connected"
              ? t("botMemory.advanced.syncs", { bot: bot.name })
              : t("botMemory.advanced.local", { bot: bot.name })}
          </p>
          <LocalMemoryCopy bot={bot} active={active} />
        </div>
      </details>
    </div>
  );
}

// ── 1. Memory, saved to Nexus ───────────────────────────────────────────

const memoryButtonCls = "rounded-lg bg-control px-3 py-1.5 text-[13px] text-ink hover:bg-raised-hover disabled:opacity-50";

export function NexusMemoryCard({
  botId,
  botName,
  overview,
  loadFailed = false,
  active = true,
  initialMemories,
  onOpenSettings,
}: {
  botId: string;
  botName: string;
  overview: BotMemoryOverview | null;
  loadFailed?: boolean;
  active?: boolean;
  /** Tests render a list without fetching. */
  initialMemories?: BotMemoryItem[];
  onOpenSettings: (section: "mcpServers" | "memory") => void;
}) {
  const state = overview?.nexus.state;
  return (
    <div className="rounded-xl bg-card p-4" data-memory-state={state ?? "loading"}>
      <div className="flex items-center gap-2 text-[15px] font-medium text-ink">
        {state === "connected" ? <Cloud size={16} className="text-accent-text" /> : <HardDrive size={16} className="text-ink-secondary" />}
        {!state || state === "connected" ? t("botMemory.nexus.title") : t("botMemory.local.title")}
      </div>
      {!overview ? (
        <p className="mt-1 text-[13px] text-ink-secondary">{loadFailed ? t("botMemory.nexus.loadFailed", { bot: botName }) : t("botMemory.loading")}</p>
      ) : (
        <>
          <p className="mt-1 text-[13px] leading-relaxed text-ink-secondary">{memoryStateText(overview.nexus.state, botName, overview.nexus.scope)}</p>
          {state === "connected" && (
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px]">
              <span className="inline-flex items-center gap-1.5 text-success">
                <span className="h-2 w-2 rounded-full bg-success" aria-hidden />
                {accountText(overview.account)}
              </span>
              {overview.nexus.pending > 0 && (
                <span className="text-ink-secondary">{t("botMemory.nexus.pending", { count: overview.nexus.pending })}</span>
              )}
            </div>
          )}
          {state === "not_connected" && (
            <button type="button" className={cn(memoryButtonCls, "mt-3")} onClick={() => onOpenSettings("mcpServers")}>
              {t("botMemory.nexus.connect")}
            </button>
          )}
          {state === "off" && (
            <button type="button" className={cn(memoryButtonCls, "mt-3")} onClick={() => onOpenSettings("memory")}>
              {t("botMemory.nexus.openSettings")}
            </button>
          )}
          {state === "connected" && <NexusMemoryList botId={botId} botName={botName} active={active} initial={initialMemories} />}
        </>
      )}
    </div>
  );
}

function NexusMemoryList({ botId, botName, active, initial }: { botId: string; botName: string; active: boolean; initial?: BotMemoryItem[] }) {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<BotMemoryItem[] | null>(initial ?? null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<{ id: string; title: string; content: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");

  const load = async (q: string) => {
    setFailed(false);
    try {
      setItems(await fetchBotMemories(botId, q));
    } catch {
      setFailed(true);
    }
  };

  useEffect(() => {
    if (!active || initial) return;
    const timer = setTimeout(() => void load(query), query ? 300 : 0);
    return () => clearTimeout(timer);
  }, [active, botId, query]);

  const save = async () => {
    if (!editing) return;
    setBusy(editing.id);
    setError("");
    try {
      const updated = await editBotMemory(botId, editing.id, { title: editing.title, content: editing.content });
      setItems((current) => current?.map((item) => (item.id === updated.id ? updated : item)) ?? null);
      setEditing(null);
    } catch {
      setError(t("botMemory.nexus.saveFailed"));
    } finally {
      setBusy(null);
    }
  };

  const forget = async (item: BotMemoryItem) => {
    if (!window.confirm(t("botMemory.nexus.forgetConfirm"))) return;
    setBusy(item.id);
    setError("");
    try {
      await forgetBotMemory(botId, item.id);
      setItems((current) => current?.filter((row) => row.id !== item.id) ?? null);
    } catch {
      setError(t("botMemory.nexus.forgetFailed"));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mt-4">
      <label className="relative block">
        <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-secondary" />
        <input
          className={cn(inputCls, "py-1.5 pl-8 text-[13px]")}
          value={query}
          placeholder={t("botMemory.nexus.searchPlaceholder", { bot: botName })}
          aria-label={t("botMemory.nexus.searchPlaceholder", { bot: botName })}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      <div className="mt-2 text-[12px] font-medium uppercase tracking-[0.08em] text-ink-secondary">
        {query.trim() ? t("botMemory.nexus.matches") : t("botMemory.nexus.recent")}
      </div>
      {failed ? (
        <div className="mt-2 rounded-lg bg-inset px-3 py-2 text-[12.5px] leading-relaxed text-ink-secondary">
          {t("botMemory.nexus.unreachable", { bot: botName })}{" "}
          <button type="button" className="font-medium text-accent-text hover:underline" onClick={() => void load(query)}>
            {t("botMemory.tryAgain")}
          </button>
        </div>
      ) : !items ? (
        <div className="mt-2 text-[12.5px] text-ink-secondary">{t("botMemory.loading")}</div>
      ) : items.length === 0 ? (
        <div className="mt-2 text-[12.5px] text-ink-secondary">
          {query.trim() ? t("botMemory.nexus.noMatches") : t("botMemory.nexus.empty", { bot: botName })}
        </div>
      ) : (
        <ul className="mt-2 flex flex-col gap-2" aria-label={t("botMemory.nexus.recent")}>
          {items.map((item) =>
            editing?.id === item.id ? (
              <li key={item.id} className="rounded-lg bg-inset p-3">
                <input
                  className={cn(inputCls, "py-1.5 text-[13px] font-medium")}
                  value={editing.title}
                  aria-label={t("botMemory.nexus.editTitle")}
                  onChange={(event) => setEditing({ ...editing, title: event.target.value })}
                />
                <textarea
                  className={cn(inputCls, "mt-2 min-h-[110px] resize-y text-[13px] leading-relaxed")}
                  value={editing.content}
                  aria-label={t("botMemory.nexus.editContent")}
                  onChange={(event) => setEditing({ ...editing, content: event.target.value })}
                />
                <div className="mt-2 flex gap-2">
                  <button type="button" className={memoryButtonCls} disabled={busy !== null || !editing.content.trim()} onClick={() => void save()}>
                    {busy === item.id ? t("botMemory.saving") : t("botMemory.save")}
                  </button>
                  <button type="button" className="rounded-md px-2 py-1 text-[12.5px] text-ink-secondary hover:bg-control hover:text-ink" onClick={() => setEditing(null)}>
                    {t("botMemory.cancel")}
                  </button>
                </div>
              </li>
            ) : (
              <li key={item.id} className="rounded-lg bg-inset px-3 py-2">
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-medium text-ink">{item.title || t("botMemory.nexus.untitled")}</div>
                    {item.content && <div className="mt-0.5 line-clamp-2 text-[12.5px] leading-relaxed text-ink-secondary">{item.content}</div>}
                    <div className="mt-1 text-[11.5px] text-ink-secondary">
                      {[ago(item.updatedAt ?? item.createdAt), item.bot ? t("botMemory.nexus.fromBot", { bot: item.bot }) : ""].filter(Boolean).join(" · ")}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      className="rounded-md p-1 text-ink-secondary hover:bg-control hover:text-ink disabled:opacity-50"
                      aria-label={t("botMemory.nexus.edit")}
                      title={t("botMemory.nexus.edit")}
                      disabled={busy !== null}
                      onClick={() => setEditing({ id: item.id, title: item.title, content: item.content })}
                    >
                      <Pencil size={14} />
                    </button>
                    <button
                      type="button"
                      className="rounded-md p-1 text-ink-secondary hover:bg-control hover:text-danger disabled:opacity-50"
                      aria-label={t("botMemory.nexus.forget")}
                      title={t("botMemory.nexus.forget")}
                      disabled={busy !== null}
                      onClick={() => void forget(item)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              </li>
            ),
          )}
        </ul>
      )}
      {error && <div className="mt-2 text-[12.5px] text-danger">{error}</div>}
    </div>
  );
}

// ── 2. Workspace knowledge (PAW) ─────────────────────────────────────────

export function PawKnowledgeCard({ paw, botName, personal, now = Date.now() }: { paw: PawBotView; botName: string; personal: boolean; now?: number }) {
  const [suggesting, setSuggesting] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const open = async () => {
    setError("");
    try {
      await openPaw();
    } catch {
      setError(t("botMemory.paw.openFailed"));
    }
  };

  return (
    <div className="rounded-xl bg-card p-4">
      <div className="flex items-center gap-2 text-[15px] font-medium text-ink">
        <BookOpen size={16} className="text-ink-secondary" />
        {t("botMemory.paw.title")}
      </div>
      {!paw.enabled || !paw.exists ? (
        <p className="mt-1 text-[13px] leading-relaxed text-ink-secondary">{t("botMemory.paw.notSetUp")}</p>
      ) : (
        <>
          <p className="mt-1 text-[13px] leading-relaxed text-ink-secondary">
            {personal ? t("botMemory.paw.personalIntro") : t("botMemory.paw.intro", { bot: botName })}
          </p>
          <ul className="mt-3 overflow-hidden rounded-lg border border-hairline/40" aria-label={t("botMemory.paw.layersLabel", { bot: botName })}>
            {paw.layers.map((layer) => (
              <li key={layer.id} className="flex items-center gap-3 border-b border-hairline/40 px-3 py-2 last:border-b-0">
                <Check size={14} className={layer.files > 0 ? "shrink-0 text-success" : "shrink-0 text-ink-secondary/50"} aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] text-ink">{layerLabel(layer)}</div>
                  <div className="text-[11.5px] text-ink-secondary">{layerDetail(layer, now)}</div>
                </div>
                {layer.locked && (
                  <span className="inline-flex shrink-0 items-center gap-1 text-[11.5px] text-ink-secondary" title={t("botMemory.paw.lockedHint")}>
                    <Lock size={12} />
                    {t("botMemory.paw.locked")}
                  </span>
                )}
              </li>
            ))}
          </ul>
          <div className="mt-2 text-[12px] text-ink-secondary">
            {paw.lastSync ? t("botMemory.paw.lastSync", { when: ago(paw.lastSync.at, now) }) : t("botMemory.paw.neverSynced")}
            {paw.pendingChanges + paw.filedChanges > 0 && (
              <> · {t("botMemory.paw.waiting", { count: paw.pendingChanges + paw.filedChanges })}</>
            )}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className={cn(memoryButtonCls, "inline-flex items-center gap-1.5")} onClick={() => void open()}>
              <FolderOpen size={14} />
              {t("botMemory.paw.open")}
            </button>
            {!personal && (
              <button type="button" className={memoryButtonCls} onClick={() => { setSuggesting((value) => !value); setNotice(""); }}>
                {t("botMemory.paw.suggest")}
              </button>
            )}
          </div>
          {suggesting && !personal && (
            <SuggestChangeForm
              onSent={() => { setSuggesting(false); setNotice(t("botMemory.paw.suggestSent")); }}
              onCancel={() => setSuggesting(false)}
            />
          )}
          {notice && <div className="mt-2 text-[12.5px] text-success" role="status">{notice}</div>}
          {error && <div className="mt-2 text-[12.5px] text-danger">{error}</div>}
        </>
      )}
    </div>
  );
}

function SuggestChangeForm({ onSent, onCancel }: { onSent: () => void; onCancel: () => void }) {
  const [files, setFiles] = useState<PawSuggestable[] | null>(null);
  const [path, setPath] = useState("");
  const [text, setText] = useState("");
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetchPawSuggestable()
      .then((next) => { setFiles(next); setPath((current) => current || next[0]?.path || ""); })
      .catch(() => setFiles([]));
  }, []);

  const send = async () => {
    setBusy(true);
    setError("");
    try {
      await suggestPawChange({ path, text, why });
      onSent();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("botMemory.paw.suggestFailed"));
    } finally {
      setBusy(false);
    }
  };

  if (files && files.length === 0) return <p className="mt-3 text-[12.5px] text-ink-secondary">{t("botMemory.paw.nothingToSuggest")}</p>;
  return (
    <div className="mt-3 rounded-lg bg-inset p-3">
      <p className="text-[12.5px] leading-relaxed text-ink-secondary">{t("botMemory.paw.suggestIntro")}</p>
      <select
        className={cn(inputCls, "mt-2 py-1.5 text-[13px]")}
        value={path}
        aria-label={t("botMemory.paw.suggestFile")}
        onChange={(event) => setPath(event.target.value)}
      >
        {(files ?? []).map((file) => (
          <option key={file.path} value={file.path}>
            {file.layer === "org" ? t("botMemory.paw.layer.org") : t("botMemory.paw.layer.department")}: {file.name}
          </option>
        ))}
      </select>
      <textarea
        className={cn(inputCls, "mt-2 min-h-[110px] resize-y text-[13px] leading-relaxed")}
        value={text}
        placeholder={t("botMemory.paw.suggestText")}
        aria-label={t("botMemory.paw.suggestText")}
        onChange={(event) => setText(event.target.value)}
      />
      <input
        className={cn(inputCls, "mt-2 py-1.5 text-[13px]")}
        value={why}
        placeholder={t("botMemory.paw.suggestWhy")}
        aria-label={t("botMemory.paw.suggestWhy")}
        onChange={(event) => setWhy(event.target.value)}
      />
      <div className="mt-2 flex gap-2">
        <button type="button" className={memoryButtonCls} disabled={busy || !path || !text.trim()} onClick={() => void send()}>
          {busy ? t("botMemory.saving") : t("botMemory.paw.suggestSend")}
        </button>
        <button type="button" className="rounded-md px-2 py-1 text-[12.5px] text-ink-secondary hover:bg-control hover:text-ink" onClick={onCancel}>
          {t("botMemory.cancel")}
        </button>
      </div>
      {error && <div className="mt-2 text-[12.5px] text-danger">{error}</div>}
    </div>
  );
}

// ── 3. Advanced: the copy on this computer ───────────────────────────────

function LocalMemoryCopy({ bot, active }: { bot: Bot; active: boolean }) {
  const { capabilities } = useDesktopCapabilities();
  const [overview, setOverview] = useState<MemoryOverview | null>(null);
  const [journal, setJournal] = useState<MemoryJournalRow[] | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [savedDraft, setSavedDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [reverting, setReverting] = useState<string | null>(null);
  const [newTopic, setNewTopic] = useState("");

  const refresh = async (openPath?: string) => {
    const [nextOverview, nextJournal] = await Promise.all([fetchMemoryOverview(bot.id), fetchMemoryJournal(bot.id)]);
    setOverview(nextOverview);
    setJournal(nextJournal);
    if (openPath) {
      const doc = await fetchMemoryDoc(bot.id, openPath);
      setEditing({ path: doc.path, text: doc.text, hash: doc.hash, dirty: false, readOnly: openPath.startsWith("memory/log/") });
    }
  };

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    setError(null);
    // a dirty draft survives a re-activation; everything else re-reads
    const keepDraft = editing?.dirty === true;
    refresh(keepDraft ? undefined : (editing?.path ?? MEMORY_INDEX)).catch((e: unknown) => {
      if (!cancelled) setError(errorText(e));
    });
    return () => {
      cancelled = true;
    };
  }, [active, bot.id]);

  const open = async (path: string) => {
    setError(null);
    setConflict(null);
    try {
      const doc = await fetchMemoryDoc(bot.id, path);
      setEditing({ path: doc.path, text: doc.text, hash: doc.hash, dirty: false, readOnly: path.startsWith("memory/log/") });
    } catch (e) {
      setError(errorText(e));
    }
  };

  const save = async (expectedHash: string | undefined) => {
    if (!editing) return;
    setSaving(true);
    setError(null);
    try {
      const result = await saveMemoryDoc(bot.id, editing.path, editing.text, expectedHash);
      if (!result.ok) {
        setConflict({ path: editing.path, current: result.current, currentHash: result.currentHash });
        return;
      }
      setConflict(null);
      setSavedDraft(null);
      setEditing({ ...editing, text: result.doc.text, hash: result.doc.hash, dirty: false });
      setOverview(result.overview);
      setJournal(await fetchMemoryJournal(bot.id));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  /** Reload keeps the person's words: the draft moves under the editor
   * as read-only text so nothing typed is lost, and the editor shows the
   * bot's version. */
  const reloadFromConflict = () => {
    if (!conflict || !editing) return;
    setSavedDraft(editing.text);
    setEditing({ ...editing, text: conflict.current, hash: conflict.currentHash, dirty: false });
    setConflict(null);
  };

  const remove = async (file: MemoryFileInfo) => {
    if (!window.confirm(`Delete ${file.name}? The journal below can bring it back.`)) return;
    setError(null);
    try {
      const { overview: next } = await deleteMemoryDoc(bot.id, file.path);
      setOverview(next);
      setJournal(await fetchMemoryJournal(bot.id));
      if (editing?.path === file.path) setEditing(null);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const createTopic = async () => {
    const name = topicFileName(newTopic);
    if (!name) {
      setError("Give the topic a name — letters, numbers, spaces, dots or dashes.");
      return;
    }
    setNewTopic("");
    await open(`memory/${name}`);
    setEditing((current) => (current ? { ...current, dirty: true, text: current.text || `# ${name.replace(/\.md$/, "")}\n\n` } : current));
  };

  const revert = async (row: MemoryJournalRow) => {
    setReverting(row.id);
    setError(null);
    try {
      const result = await revertMemoryChange(bot.id, row.id);
      setOverview(result.overview);
      setJournal(await fetchMemoryJournal(bot.id));
      if (editing?.path === row.path && !editing.dirty) {
        setEditing({ ...editing, text: result.text, hash: result.hash });
      }
      setNotice(`Put ${row.path} back the way it was.`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setReverting(null);
    }
  };

  const openLocation = async (target: "obsidian" | "folder") => {
    setError(null);
    setNotice(null);
    try {
      await openMemoryLocation(bot.id, target);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const home = capabilities.host.homeDir;

  return (
    <div className="flex flex-col gap-4">
      {overview && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-ink-secondary" title={overview.workspacePath}>
            {shortPath(overview.workspacePath, home)}
          </span>
          <button type="button" className={buttonCls} onClick={() => void openLocation("obsidian")}>
            Open in Obsidian
          </button>
          <button type="button" className={cn(buttonCls, "inline-flex items-center gap-1.5")} onClick={() => void openLocation("folder")}>
            <FolderOpen size={14} />
            {fileManagerLabel(capabilities.host.platform)}
          </button>
        </div>
      )}

      {overview && <MemoryGauge index={overview.index} />}

      {editing && (
        <div className="rounded-xl bg-card p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate font-mono text-[12.5px] text-ink">{editing.path}</span>
            {editing.path !== MEMORY_INDEX && (
              <button type="button" className={quietButtonCls} onClick={() => void open(MEMORY_INDEX)}>
                Back to MEMORY.md
              </button>
            )}
          </div>
          {conflict && (
            <ConflictNotice
              botName={bot.name}
              busy={saving}
              onReload={reloadFromConflict}
              onOverwrite={() => void save(conflict.currentHash)}
            />
          )}
          <textarea
            className={cn(inputCls, "mt-2 min-h-[200px] resize-y font-mono text-[12.5px] leading-relaxed")}
            value={editing.text}
            readOnly={editing.readOnly}
            placeholder={
              editing.path === MEMORY_INDEX
                ? "Nothing remembered yet. The bot writes durable notes here — or add your own."
                : "Write the note here."
            }
            aria-label={editing.path === MEMORY_INDEX ? "Bot memory" : `Memory file ${editing.path}`}
            onChange={(e) => setEditing({ ...editing, text: e.target.value, dirty: true })}
          />
          {editing.readOnly ? (
            <p className="mt-2 text-[12px] text-ink-secondary">Daily logs are the bot's own record of what it did; they are not loaded into conversations and are read-only here.</p>
          ) : (
            <div className="mt-2 flex items-center gap-3">
              <button type="button" onClick={() => void save(editing.hash)} disabled={saving || !editing.dirty} className={buttonCls}>
                {saving ? "Saving…" : "Save"}
              </button>
              {editing.dirty && (
                <button type="button" className={quietButtonCls} disabled={saving} onClick={() => void open(editing.path)}>
                  Discard changes
                </button>
              )}
            </div>
          )}
          {savedDraft !== null && (
            <div className="mt-3">
              <div className="mb-1 text-[12px] text-ink-secondary">Your unsaved draft, kept so nothing is lost:</div>
              <pre className="max-h-[160px] overflow-auto whitespace-pre-wrap rounded-lg border border-hairline/40 bg-inset p-3 font-mono text-[12px] leading-relaxed text-ink">
                {savedDraft}
              </pre>
              <button type="button" className={cn(quietButtonCls, "mt-1")} onClick={() => setSavedDraft(null)}>
                Dismiss draft
              </button>
            </div>
          )}
        </div>
      )}

      {overview && (
        <div className="rounded-xl bg-card p-4">
          <MemoryFileRows
            title="Topic files"
            hint="Longer notes the bot reads on demand. Click one to edit it."
            files={overview.topics}
            selected={editing?.path}
            onOpen={(file) => void open(file.path)}
            onDelete={(file) => void remove(file)}
          />
          <div className="mt-3 flex items-center gap-2">
            <input
              className={cn(inputCls, "py-1.5 text-[13px]")}
              value={newTopic}
              placeholder="New topic name, e.g. clients"
              aria-label="New topic name"
              onChange={(e) => setNewTopic(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void createTopic();
              }}
            />
            <button type="button" className={buttonCls} disabled={!newTopic.trim()} onClick={() => void createTopic()}>
              New topic
            </button>
          </div>
          {overview.logs.length > 0 && (
            <div className="mt-4">
              <MemoryFileRows
                title="Daily logs"
                hint="What the bot did each day, in its own words. Not loaded into conversations."
                files={overview.logs}
                selected={editing?.path}
                onOpen={(file) => void open(file.path)}
                onDelete={(file) => void remove(file)}
              />
            </div>
          )}
        </div>
      )}

      <div className="rounded-xl bg-card p-4">
        <div className="text-[15px] font-medium text-ink">Changes</div>
        <p className="mt-1 text-[13px] leading-relaxed text-ink-secondary">
          Every change to these files, whoever made it. Undo puts a file back the way it was before that change.
        </p>
        <div className="mt-3">
          <MemoryJournalList rows={journal} botName={bot.name} reverting={reverting} onRevert={(row) => void revert(row)} />
        </div>
      </div>

      {notice && <div className="text-[12.5px] text-ink-secondary">{notice}</div>}
      {error && <div className="text-[12.5px] text-danger">{error}</div>}
    </div>
  );
}

// ── presentational pieces (tested through renderToStaticMarkup) ─────────

export function MemoryGauge({ index }: { index: MemoryCapacity }) {
  const status = capacityStatus(index);
  const fill = status.level === "over" ? "bg-danger" : status.level === "near" ? "bg-warning" : "bg-accent";
  return (
    <div className={cn("rounded-xl p-4", status.level === "over" ? "border border-danger/30 bg-danger/10" : "bg-card")}>
      <div className="flex items-center justify-between gap-3 text-[13px]">
        <span className="font-medium text-ink">How much of MEMORY.md loads</span>
        <span className={cn("text-[12px]", status.level === "over" ? "text-danger" : "text-ink-secondary")}>
          {index.lines} / {index.maxLines} lines · {formatBytes(index.bytes)} / {formatBytes(index.maxBytes)}
        </span>
      </div>
      <GaugeBar label="Lines" share={status.lineShare} fill={fill} />
      <GaugeBar label="Size" share={status.byteShare} fill={fill} />
      <p className={cn("mt-2 text-[12.5px] leading-relaxed", status.level === "over" ? "text-danger" : "text-ink-secondary")}>
        {status.warning ?? status.sentence}
      </p>
      {status.warning && <p className="mt-1 text-[12px] text-ink-secondary">{status.sentence}</p>}
    </div>
  );
}

function GaugeBar({ label, share, fill }: { label: string; share: number; fill: string }) {
  const width = `${Math.min(100, Math.round(share * 100))}%`;
  return (
    <div className="mt-2 flex items-center gap-2 text-[11.5px] text-ink-secondary">
      <span className="w-10 shrink-0">{label}</span>
      <div
        className="h-1.5 flex-1 overflow-hidden rounded-full bg-inset"
        role="meter"
        aria-label={`${label} used`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(100, Math.round(share * 100))}
      >
        <div className={cn("h-full rounded-full", fill)} style={{ width }} />
      </div>
    </div>
  );
}

export function ConflictNotice({
  botName,
  busy,
  onReload,
  onOverwrite,
}: {
  botName: string;
  busy: boolean;
  onReload: () => void;
  onOverwrite: () => void;
}) {
  return (
    <div className="mt-2 rounded-lg border border-warning/25 bg-warning/10 p-3 text-[12.5px] leading-relaxed text-ink">
      <div className="font-medium">{botName} changed this file while you were editing.</div>
      <div className="mt-0.5 text-ink-secondary">
        Nothing has been saved. Reload to see {botName}'s version (your draft is kept below), or overwrite it with yours.
      </div>
      <div className="mt-2 flex gap-2">
        <button type="button" className={buttonCls} disabled={busy} onClick={onReload}>
          Reload
        </button>
        <button type="button" className={buttonCls} disabled={busy} onClick={onOverwrite}>
          Overwrite with mine
        </button>
      </div>
    </div>
  );
}

export function MemoryFileRows({
  title,
  hint,
  files,
  selected,
  onOpen,
  onDelete,
}: {
  title: string;
  hint: string;
  files: MemoryFileInfo[];
  selected?: string;
  onOpen: (file: MemoryFileInfo) => void;
  onDelete: (file: MemoryFileInfo) => void;
}) {
  return (
    <div>
      <div className="text-[12px] font-medium uppercase tracking-[0.08em] text-ink-secondary">{title}</div>
      <div className="mt-0.5 text-[12px] text-ink-secondary">{hint}</div>
      {files.length === 0 ? (
        <div className="mt-2 text-[12.5px] text-ink-secondary">None yet.</div>
      ) : (
        <div className="mt-2 overflow-hidden rounded-lg border border-hairline/40">
          {files.map((file) => (
            <div
              key={file.path}
              className={cn(
                "flex items-center gap-2 border-b border-hairline/40 px-3 py-2 last:border-b-0",
                selected === file.path ? "bg-control/60" : "hover:bg-control/40",
              )}
            >
              <button type="button" onClick={() => onOpen(file)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
                <FileText size={14} className="shrink-0 text-ink-secondary" />
                <span className="truncate font-mono text-[12.5px] text-ink">{file.name}</span>
                <span className="shrink-0 text-[11.5px] text-ink-secondary">
                  {formatBytes(file.bytes)} · {relativeTime(file.modifiedAt)}
                </span>
              </button>
              <button
                type="button"
                onClick={() => onDelete(file)}
                aria-label={`Delete ${file.name}`}
                title="Delete"
                className="shrink-0 rounded-md p-1 text-ink-secondary hover:bg-control hover:text-danger"
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function MemoryJournalList({
  rows,
  botName,
  reverting,
  onRevert,
  now = Date.now(),
}: {
  rows: MemoryJournalRow[] | null;
  botName: string;
  reverting: string | null;
  onRevert: (row: MemoryJournalRow) => void;
  now?: number;
}) {
  if (!rows) return <div className="text-[13px] text-ink-secondary">Loading…</div>;
  if (rows.length === 0) return <div className="text-[13px] text-ink-secondary">No changes recorded yet.</div>;
  return (
    <div className="flex flex-col gap-2">
      {rows.map((row) => {
        const source = journalSource(row);
        return (
          <div key={row.id} className="rounded-lg bg-inset px-3 py-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1 text-[13px] leading-relaxed text-ink">
                <span>{journalSummary(row, botName)}</span>
                {" · "}
                <span className="text-ink-secondary">{relativeTime(row.at, now)}</span>
                {source && (
                  <>
                    {" · "}
                    <span className="text-ink-secondary">{source}</span>
                  </>
                )}
              </div>
              {row.canRevert ? (
                <button
                  type="button"
                  disabled={reverting !== null}
                  onClick={() => onRevert(row)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-accent-text hover:bg-accent/10 disabled:opacity-50"
                >
                  <RotateCcw size={12} />
                  {reverting === row.id ? "Undoing…" : "Undo"}
                </button>
              ) : (
                <span className="shrink-0 text-[11.5px] text-ink-secondary" title={row.revertUnavailableReason}>
                  Can't undo
                </span>
              )}
            </div>
            {row.diff && (
              <details className="mt-1">
                <summary className="cursor-pointer text-[12px] text-ink-secondary">
                  +{row.added} −{row.removed} · show what changed
                </summary>
                <pre className="mt-1 max-h-[240px] overflow-auto whitespace-pre-wrap rounded-md bg-card p-2 font-mono text-[11.5px] leading-relaxed text-ink">
                  {row.diff}
                </pre>
              </details>
            )}
          </div>
        );
      })}
    </div>
  );
}
