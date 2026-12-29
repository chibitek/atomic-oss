// Linked repos UI: Settings > Repos, the repo picker used in the thread
// header, bot settings and group chat settings, the per-thread worktree
// toggle and branch chip, and the worktree actions (remove, open a pull
// request) with the cleanup prompt shown after a thread is archived or
// deleted. The server owns every rule (server/repo-links.ts); this file only
// shows them and sends what the person chose.
import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ExternalLink, FolderGit2, FolderOpen, GitBranch, GitPullRequest, Loader2, Plus, RefreshCw, Trash2, X } from "lucide-react";

import { api, useStore } from "@/state/store";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/cn";
import { COMPACT_BUBBLE } from "@/lib/compact-chip";
import { shortPath } from "@/lib/short-path";
import {
  MAX_LINKED_REPOS, onWorktreeCleanupOffer, reorderRepoIds, threadRepoLinks, useRepos,
  type Repo, type ThreadWorktree, type WorktreeEntry,
} from "@/lib/repos";
import { ConfirmDialog } from "./ConfirmDialog";
import { RepoAddMenu } from "./RepoAddMenu";
import { useDesktopCapabilities } from "./DesktopCapabilities";
import { Card, Switch } from "./SettingsPrimitives";

const buttonCls = "flex shrink-0 items-center gap-1.5 rounded-lg bg-raised px-3 py-2 text-[13px] text-ink hover:bg-raised-hover disabled:opacity-50";
const quietCls = "rounded-md p-1.5 text-ink-secondary hover:bg-raised hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent";
const inputCls = "min-w-0 flex-1 rounded-lg border border-hairline/40 bg-inset px-3 py-2 font-mono text-[12.5px] text-ink placeholder:text-ink-secondary focus:border-hairline focus:outline-none";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function useHome(): string | undefined {
  const { capabilities } = useDesktopCapabilities();
  return capabilities.host.homeDir;
}

// ── Settings > Repos ─────────────────────────────────────────────────────

export function ReposSettings() {
  const { repos, worktrees, error, refresh } = useRepos();
  const home = useHome();
  const [path, setPath] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [folder, setFolder] = useState("~/repos");
  const [found, setFound] = useState<{ folder: string; repos: Array<{ name: string; path: string; remoteUrl: string | null; defaultBranch: string | null; repoId?: string }>; truncated: boolean } | null>(null);
  const [finding, setFinding] = useState(false);
  const [findError, setFindError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Repo | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ id: string; text: string } | null>(null);

  const add = async (target: string) => {
    setAdding(true);
    setAddError(null);
    try {
      await api("/api/repos", { method: "POST", body: JSON.stringify({ path: target }) });
      setPath("");
      await refresh();
      if (found) setFound({ ...found, repos: found.repos.map((entry) => entry.path === target ? { ...entry, repoId: "added" } : entry) });
    } catch (cause) {
      setAddError(errorText(cause));
    } finally {
      setAdding(false);
    }
  };
  const pick = async () => {
    const chosen = await window.ogb?.pickFolder?.(path || undefined);
    if (chosen) setPath(chosen);
  };
  const find = async () => {
    setFinding(true);
    setFindError(null);
    try {
      const expanded = folder.trim() === "~" || folder.trim().startsWith("~/") ? `${home ?? "~"}${folder.trim().slice(1)}` : folder.trim();
      setFound(await api(`/api/repos/discover${expanded ? `?folder=${encodeURIComponent(expanded)}` : ""}`));
    } catch (cause) {
      setFindError(errorText(cause));
    } finally {
      setFinding(false);
    }
  };
  const rowAction = async (repo: Repo, action: "refresh" | "remove") => {
    setBusyId(repo.id);
    setRowError(null);
    try {
      if (action === "refresh") await api(`/api/repos/${repo.id}/refresh`, { method: "POST" });
      else await api(`/api/repos/${repo.id}`, { method: "DELETE" });
      await refresh();
    } catch (cause) {
      setRowError({ id: repo.id, text: errorText(cause) });
    } finally {
      setBusyId(null);
      setRemoving(null);
    }
  };

  return (
    <>
      <Card title={t("repos.list.title")} subtitle={t("repos.settings.subtitle")}>
        {error && <div role="alert" className="mb-3 text-[12px] text-danger">{error}</div>}
        {repos === null && !error ? (
          <div className="flex items-center gap-2 text-[13px] text-ink-secondary"><Loader2 size={14} className="animate-spin" /></div>
        ) : repos?.length ? (
          <ul className="divide-y divide-hairline/40" data-testid="repos-list">
            {repos.map((repo) => (
              <li key={repo.id} className="flex items-start gap-3 py-2.5 first:pt-0 last:pb-0">
                <FolderGit2 size={16} className="mt-0.5 shrink-0 text-ink-secondary" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[14px] font-medium text-ink">{repo.name}</div>
                  <div className="truncate font-mono text-[12px] text-ink-secondary" title={repo.path}>{shortPath(repo.path, home)}</div>
                  <div className="truncate text-[12px] text-ink-secondary" title={repo.remoteUrl ?? undefined}>
                    {repo.remoteUrl ?? t("repos.list.noRemote")}
                    {repo.defaultBranch && <> · {t("repos.list.branch", { branch: repo.defaultBranch })}</>}
                  </div>
                  {rowError?.id === repo.id && <div role="alert" className="mt-1 text-[12px] text-danger">{rowError.text}</div>}
                </div>
                <button type="button" className={quietCls} disabled={busyId === repo.id} onClick={() => void rowAction(repo, "refresh")}
                  title={t("repos.list.refresh")} aria-label={t("repos.list.refresh")}>
                  <RefreshCw size={14} className={busyId === repo.id ? "animate-spin" : undefined} />
                </button>
                <button type="button" className={quietCls} disabled={busyId === repo.id} onClick={() => setRemoving(repo)}
                  title={t("repos.list.remove", { name: repo.name })} aria-label={t("repos.list.remove", { name: repo.name })}>
                  <Trash2 size={14} />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <div className="text-[13px] text-ink-secondary">{t("repos.list.empty")}</div>
        )}
      </Card>

      <Card title={t("repos.add.title")}>
        <form className="flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); if (path.trim()) void add(path.trim()); }}>
          <input className={inputCls} value={path} onChange={(event) => setPath(event.target.value)} placeholder={t("repos.add.placeholder")} aria-label={t("repos.add.placeholder")} />
          {window.ogb?.pickFolder && (
            <button type="button" className={buttonCls} disabled={adding} onClick={() => void pick()}>
              <FolderOpen size={14} /> {t("repos.add.choose")}
            </button>
          )}
          <button type="submit" className={buttonCls} disabled={adding || !path.trim()}>
            {adding ? t("repos.add.adding") : t("repos.add.submit")}
          </button>
        </form>
        {addError && <div role="alert" className="mt-2 text-[12px] text-danger">{addError}</div>}
      </Card>

      <Card title={t("repos.discover.title")} subtitle={t("repos.discover.detail")}>
        <form className="flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); void find(); }}>
          <input className={inputCls} value={folder} onChange={(event) => setFolder(event.target.value)} aria-label={t("repos.discover.title")} />
          <button type="submit" className={buttonCls} disabled={finding}>
            {finding ? t("repos.discover.searching") : t("repos.discover.submit")}
          </button>
        </form>
        {findError && <div role="alert" className="mt-2 text-[12px] text-danger">{findError}</div>}
        {found && (
          found.repos.length ? (
            <ul className="mt-3 divide-y divide-hairline/40" data-testid="repos-discovered">
              {found.repos.map((entry) => (
                <li key={entry.path} className="flex items-center gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13.5px] text-ink">{entry.name}</div>
                    <div className="truncate text-[12px] text-ink-secondary">{entry.remoteUrl ?? t("repos.list.noRemote")}</div>
                  </div>
                  {entry.repoId ? (
                    <span className="text-[12px] text-ink-secondary">{t("repos.discover.added")}</span>
                  ) : (
                    <button type="button" className={buttonCls} disabled={adding} onClick={() => void add(entry.path)}>
                      <Plus size={13} /> {t("repos.add.submit")}
                    </button>
                  )}
                </li>
              ))}
              {found.truncated && <li className="py-2 text-[12px] text-ink-secondary">{t("repos.discover.truncated")}</li>}
            </ul>
          ) : (
            <div className="mt-3 text-[13px] text-ink-secondary">{t("repos.discover.none", { folder: shortPath(found.folder, home) })}</div>
          )
        )}
      </Card>

      {worktrees.length > 0 && (
        <Card title={t("repos.worktrees.title")} subtitle={t("repos.worktrees.detail")}>
          <ul className="space-y-3">
            {worktrees.map((entry) => (
              <li key={entry.threadId} className="rounded-lg border border-hairline/40 p-3">
                <div className="mb-2 truncate text-[13px] text-ink">{entry.title} · {entry.owner.name} · {entry.repoName}</div>
                <WorktreeActions threadId={entry.threadId} initial={entry} />
              </li>
            ))}
          </ul>
        </Card>
      )}

      <ConfirmDialog
        open={removing !== null}
        title={t("repos.list.removeTitle")}
        body={t("repos.list.removeBody", { name: removing?.name ?? "" })}
        confirmLabel={t("repos.list.removeConfirm")}
        tone="neutral"
        pending={busyId !== null}
        onCancel={() => setRemoving(null)}
        onConfirm={() => removing && void rowAction(removing, "remove")}
      />
    </>
  );
}

// ── the repo list editor ─────────────────────────────────────────────────

/** Chips for linked repos, primary first, with reorder, unlink and add. */
export function RepoLinksEditor({
  ids, pinnedPrimary, onChange, disabled, threadId,
}: {
  ids: string[];
  /** undefined before a thread's first turn; a repo id or null after it */
  pinnedPrimary?: string | null;
  onChange: (ids: string[]) => void;
  disabled?: boolean;
  /** From a thread's picker: a GitHub clone links itself to the thread when done. */
  threadId?: string;
}) {
  const { repos } = useRepos();
  const { dispatch } = useStore();
  const [addError, setAddError] = useState<string | null>(null);
  const byId = new Map((repos ?? []).map((repo) => [repo.id, repo]));
  const hasPrimary = pinnedPrimary !== null;
  const openSettings = () => dispatch({ type: "toggleAppSettings", open: true, section: "repos" });

  return (
    <div>
      {ids.length ? (
        <ul className="space-y-1.5" data-testid="repo-links">
          {ids.map((id, index) => {
            const repo = byId.get(id);
            const name = repo?.name ?? id;
            const primary = index === 0 && hasPrimary;
            const fixed = typeof pinnedPrimary === "string" && id === pinnedPrimary;
            return (
              <li key={id} className="flex items-center gap-2 rounded-lg border border-hairline/40 bg-inset px-2.5 py-1.5">
                <FolderGit2 size={14} className="shrink-0 text-ink-secondary" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[13px] text-ink">{name}</span>
                    {primary && <span className="rounded-full bg-accent/12 px-1.5 py-px text-[10.5px] font-medium text-accent">{t("repos.picker.primary")}</span>}
                  </div>
                  {!repo && <div className="text-[11.5px] text-danger">{t("repos.picker.missing")}</div>}
                </div>
                <button type="button" className={quietCls} disabled={disabled || index === 0 || fixed || (typeof pinnedPrimary === "string" && ids[index - 1] === pinnedPrimary)}
                  onClick={() => onChange(reorderRepoIds(ids, index, -1, pinnedPrimary))} aria-label={t("repos.picker.moveUp", { name })} title={t("repos.picker.moveUp", { name })}>
                  <ArrowUp size={13} />
                </button>
                <button type="button" className={quietCls} disabled={disabled || index === ids.length - 1 || fixed}
                  onClick={() => onChange(reorderRepoIds(ids, index, 1, pinnedPrimary))} aria-label={t("repos.picker.moveDown", { name })} title={t("repos.picker.moveDown", { name })}>
                  <ArrowDown size={13} />
                </button>
                <button type="button" className={quietCls} disabled={disabled || fixed}
                  onClick={() => onChange(ids.filter((candidate) => candidate !== id))} aria-label={t("repos.picker.removeRepo", { name })} title={t("repos.picker.removeRepo", { name })}>
                  <X size={13} />
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="text-[13px] text-ink-secondary">{t("repos.picker.none")}</div>
      )}
      <div className="mt-2 flex items-start gap-2">
        {ids.length < MAX_LINKED_REPOS
          ? <RepoAddMenu repos={repos ?? []} ids={ids} threadId={threadId} disabled={disabled} onPick={(id) => onChange([...ids, id])} onError={setAddError} />
          : <span className="flex-1" />}
        <button type="button" onClick={openSettings} className="shrink-0 text-[12px] text-ink-secondary underline-offset-2 hover:text-ink hover:underline">
          {t("repos.picker.openSettings")}
        </button>
      </div>
      {addError && <div role="alert" className="mt-2 text-[12px] text-danger">{addError}</div>}
    </div>
  );
}

/** Repos for a bot or a group chat, and whether new threads get worktrees. */
export function ParentReposCard({ kind, target, request = api }: {
  kind: "bot" | "group";
  target: { id: string; repoIds?: string[]; worktreeDefault?: boolean };
  /** Bot settings pass their editor's transport. */
  request?: typeof api;
}) {
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const path = kind === "bot" ? `/api/bots/${target.id}` : `/api/groups/${target.id}`;
  const save = async (patch: { repoIds?: string[] | null; worktreeDefault?: boolean | null }) => {
    setSaving(true);
    setError(null);
    try {
      await request(path, { method: "PATCH", body: JSON.stringify(patch) });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="rounded-xl bg-card p-4" data-testid={`${kind}-repos`}>
      <div className="text-[15px] font-medium text-ink">{t("repos.bot.title")}</div>
      <div className="mt-0.5 text-[13px] text-ink-secondary">{kind === "bot" ? t("repos.bot.detail") : t("repos.group.detail")}</div>
      <div className="mt-3">
        <RepoLinksEditor ids={target.repoIds ?? []} onChange={(ids) => void save({ repoIds: ids.length ? ids : null })} disabled={saving} />
      </div>
      <div className="mt-3 flex items-start justify-between gap-4">
        <div>
          <div className="text-[13.5px] text-ink">{t("repos.worktree.defaultToggle")}</div>
          <div className="mt-0.5 text-[12px] text-ink-secondary">{t("repos.worktree.defaultDetail")}</div>
        </div>
        <Switch checked={target.worktreeDefault === true} disabled={saving} aria-label={t("repos.worktree.defaultToggle")}
          onClick={() => void save({ worktreeDefault: target.worktreeDefault ? null : true })} />
      </div>
      <div className="mt-3 text-[12px] text-ink-secondary">{t("repos.picker.hostOnly")}</div>
      {error && <div role="alert" className="mt-2 text-[12px] text-danger">{error}</div>}
    </div>
  );
}

// ── the thread header chip ───────────────────────────────────────────────

type ThreadRepoState = {
  threadId: string;
  repoIds?: string[];
  worktree?: boolean;
  repoPrimary?: string | null;
  worktreeInfo?: ThreadWorktree;
  /** bot tasks */
  cwd?: string | null;
  /** room threads */
  pinnedCwd?: string | null;
};

/** The thread's repos in its header: the branch when it has a worktree,
 * else the primary repo; opens the editor for this thread's own list. */
export function ThreadReposChip({
  kind, parent, thread, showLabel = false,
}: {
  kind: "bot" | "group";
  parent: { repoIds?: string[]; worktreeDefault?: boolean };
  thread: ThreadRepoState | undefined; showLabel?: boolean;
}) {
  const { repos, error: listError } = useRepos();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!wrapper.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, [open]);
  if (!thread) return null;

  const links = threadRepoLinks(thread, parent, kind);
  // A session that cannot read Settings > Repos (not an Administrator) has
  // nothing to manage here unless repos are already linked.
  if (listError && !links.ids.length) return null;
  const started = thread.repoPrimary !== undefined || (kind === "bot" ? thread.cwd !== undefined : thread.pinnedCwd !== undefined);
  const pinned = thread.repoPrimary !== undefined ? thread.repoPrimary : started ? null : undefined;
  const worktree = thread.worktreeInfo && !thread.worktreeInfo.removedAt ? thread.worktreeInfo : undefined;
  const byId = new Map((repos ?? []).map((repo) => [repo.id, repo]));
  const primaryName = pinned !== null && links.ids[0] ? byId.get(links.ids[0])?.name ?? null : null;
  const label = worktree?.branch ?? primaryName ?? (links.ids.length ? byId.get(links.ids[0]!)?.name ?? null : null);
  const extra = links.ids.length > 1 ? ` +${links.ids.length - 1}` : "";
  const worktreeOn = thread.worktree ?? parent.worktreeDefault ?? false;

  const save = async (patch: { repoIds?: string[] | null; worktree?: boolean | null }) => {
    setSaving(true);
    setError(null);
    try {
      await api(`/api/repos/threads/${thread.threadId}`, { method: "PATCH", body: JSON.stringify(patch) });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div ref={wrapper} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        data-testid="thread-repos-chip" aria-label={t("repos.picker.chipTitle")}
        title={worktree ? t("repos.worktree.branch", { branch: worktree.branch }) : t("repos.picker.chipTitle")}
        className={label
          ? cn("flex max-w-[200px] items-center gap-1.5 rounded-full border border-hairline/40 bg-raised/60 px-2.5 py-1 text-[12.5px] text-ink-secondary hover:bg-raised hover:text-ink", COMPACT_BUBBLE)
          : "flex items-center gap-2 rounded-md p-1.5 text-ink-secondary hover:bg-raised hover:text-ink"}
      >
        {worktree ? <GitBranch size={label ? 12 : 16} /> : <FolderGit2 size={label ? 12 : 16} />}
        {showLabel && <span>{t("repos.picker.chipTitle")}</span>}{label && !showLabel && <span className="truncate font-mono @max-4xl/chathead:hidden">{label}{worktree ? "" : extra}</span>}
      </button>
      {open && (
        <div className="absolute right-0 top-full z-50 mt-2 w-[360px] max-w-[calc(100vw-24px)] rounded-xl border border-hairline/50 bg-panel p-3 shadow-xl" role="dialog" aria-label={t("repos.picker.chipTitle")}>
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-[13px] font-semibold text-ink">{t("repos.picker.label")}</span>
            {links.source === "bot" && <span className="text-[11.5px] text-ink-secondary">{t("repos.picker.fromBot")}</span>}
            {links.source === "group" && <span className="text-[11.5px] text-ink-secondary">{t("repos.picker.fromGroup")}</span>}
          </div>
          <RepoLinksEditor ids={links.ids} pinnedPrimary={pinned} disabled={saving} threadId={thread.threadId} onChange={(ids) => void save({ repoIds: ids })} />
          {thread.repoIds !== undefined && (parent.repoIds?.length ?? 0) > 0 && (
            <button type="button" disabled={saving} onClick={() => void save({ repoIds: null })}
              className="mt-2 text-[12px] text-ink-secondary underline-offset-2 hover:text-ink hover:underline">
              {kind === "bot" ? t("repos.picker.useBot") : t("repos.picker.useGroup")}
            </button>
          )}
          {typeof pinned === "string" && <div className="mt-2 text-[12px] text-ink-secondary">{t("repos.picker.primaryFixed")}</div>}
          {pinned === null && links.ids.length > 0 && <div className="mt-2 text-[12px] text-ink-secondary">{t("repos.picker.startedWithout")}</div>}
          <div className="mt-3 flex items-start justify-between gap-4 border-t border-hairline/40 pt-3">
            <div>
              <div className="text-[13px] text-ink">{t("repos.worktree.toggle")}</div>
              <div className="mt-0.5 text-[12px] text-ink-secondary">{started ? t("repos.worktree.fixed") : t("repos.worktree.toggleDetail")}</div>
            </div>
            <Switch checked={worktreeOn} disabled={saving || started} aria-label={t("repos.worktree.toggle")}
              onClick={() => void save({ worktree: !worktreeOn })} />
          </div>
          {worktree && (
            <div className="mt-3 border-t border-hairline/40 pt-3">
              <WorktreeActions threadId={thread.threadId} />
            </div>
          )}
          {thread.worktreeInfo?.removedAt && (
            <div className="mt-3 text-[12px] text-ink-secondary">{t("repos.worktree.removed", { branch: thread.worktreeInfo.branch })}</div>
          )}
          <div className="mt-3 text-[11.5px] leading-relaxed text-ink-secondary">{t("repos.picker.hostOnly")}</div>
          {error && <div role="alert" className="mt-2 text-[12px] text-danger">{error}</div>}
        </div>
      )}
    </div>
  );
}

// ── worktree actions ─────────────────────────────────────────────────────

type WorktreeStatusResponse = {
  worktree: WorktreeEntry;
  status: { exists: boolean; clean: boolean; changes: string[]; ahead: number | null };
  github: { available: boolean; authenticated: boolean };
};

/** Branch, status, Remove worktree and Open pull request for one thread.
 * Pushing happens only after the person confirms in the panel below. */
export function WorktreeActions({ threadId, initial, onDone }: { threadId: string; initial?: WorktreeEntry; onDone?: () => void }) {
  const home = useHome();
  const { refresh } = useRepos();
  const [info, setInfo] = useState<WorktreeStatusResponse | null>(null);
  const [gone, setGone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [confirmPr, setConfirmPr] = useState(false);
  const [prTitle, setPrTitle] = useState("");
  const [pending, setPending] = useState<"remove" | "pr" | null>(null);
  const [prUrl, setPrUrl] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<WorktreeStatusResponse>(`/api/repos/worktrees/${threadId}`)
      .then((result) => { if (!cancelled) setInfo(result); })
      .catch((cause) => {
        if (cancelled) return;
        if ((cause as { status?: number }).status === 404) setGone(true);
        else setError(errorText(cause));
      });
    return () => { cancelled = true; };
  }, [threadId]);

  const entry = info?.worktree ?? initial;
  if (gone) return null;
  if (!entry) return error ? <div role="alert" className="text-[12px] text-danger">{error}</div> : <Loader2 size={14} className="animate-spin text-ink-secondary" />;
  const status = info?.status;
  const github = info?.github;

  const remove = async () => {
    setPending("remove");
    setError(null);
    try {
      await api(`/api/repos/worktrees/${threadId}/remove`, { method: "POST" });
      setGone(true);
      await refresh();
      onDone?.();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setPending(null);
      setConfirmRemove(false);
    }
  };
  const openPr = async () => {
    setPending("pr");
    setError(null);
    try {
      const result = await api<{ url: string }>(`/api/repos/worktrees/${threadId}/pull-request`, {
        method: "POST",
        // The person clicked "Push and open" below: that click is the confirmation.
        body: JSON.stringify({ confirm: true, ...(prTitle.trim() ? { title: prTitle.trim() } : {}) }),
      });
      setPrUrl(result.url);
      setConfirmPr(false);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setPending(null);
    }
  };

  return (
    <div data-testid="worktree-actions">
      <div className="flex items-center gap-1.5 text-[13px] text-ink">
        <GitBranch size={13} className="shrink-0 text-ink-secondary" />
        <span className="truncate font-mono">{entry.branch}</span>
      </div>
      <div className="mt-0.5 truncate font-mono text-[11.5px] text-ink-secondary" title={entry.path}>{shortPath(entry.path, home)}</div>
      {status && (
        <div className="mt-1 text-[12px] text-ink-secondary">
          {!status.exists ? t("repos.worktree.missing")
            : status.clean ? t("repos.worktree.clean") : t("repos.worktree.dirty", { count: status.changes.length })}
          {status.ahead !== null && status.exists && <> · {t("repos.worktree.ahead", { base: entry.baseBranch, count: status.ahead })}</>}
        </div>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className={buttonCls} disabled={pending !== null || !status || (status.exists && !status.clean)}
          title={status && status.exists && !status.clean ? t("repos.worktree.removeDisabled") : undefined}
          onClick={() => setConfirmRemove(true)}>
          <Trash2 size={13} /> {t("repos.worktree.remove")}
        </button>
        {github?.available && github.authenticated && status?.exists && (
          <button type="button" className={buttonCls} disabled={pending !== null} onClick={() => setConfirmPr(true)} data-testid="open-pr">
            <GitPullRequest size={13} /> {t("repos.pr.open")}
          </button>
        )}
      </div>
      {status && status.exists && !status.clean && <div className="mt-1.5 text-[12px] text-ink-secondary">{t("repos.worktree.removeDisabled")}</div>}
      {github && !github.available && <div className="mt-1.5 text-[12px] text-ink-secondary">{t("repos.pr.noGh")}</div>}
      {github && github.available && !github.authenticated && <div className="mt-1.5 text-[12px] text-ink-secondary">{t("repos.pr.signedOut")}</div>}
      {confirmPr && (
        <div className="mt-2 rounded-lg border border-hairline/50 bg-inset p-3" role="group" aria-label={t("repos.pr.title")}>
          <div className="text-[13px] font-medium text-ink">{t("repos.pr.title")}</div>
          <div className="mt-1 text-[12px] leading-relaxed text-ink-secondary">{t("repos.pr.body", { branch: entry.branch, base: entry.baseBranch })}</div>
          {status && !status.clean && <div className="mt-1 text-[12px] text-ink-secondary">{t("repos.pr.uncommitted")}</div>}
          <input className={cn(inputCls, "mt-2 w-full font-sans")} value={prTitle} onChange={(event) => setPrTitle(event.target.value)} placeholder={t("repos.pr.titleLabel")} aria-label={t("repos.pr.titleLabel")} />
          <div className="mt-2 flex justify-end gap-2">
            <button type="button" className="rounded-lg px-3 py-2 text-[13px] text-ink-secondary hover:text-ink" onClick={() => setConfirmPr(false)} disabled={pending !== null}>
              {t("common.cancel")}
            </button>
            <button type="button" className={cn(buttonCls, "bg-accent text-white hover:bg-accent hover:brightness-110")} disabled={pending !== null} onClick={() => void openPr()} data-testid="confirm-pr">
              {pending === "pr" ? <Loader2 size={13} className="animate-spin" /> : <GitPullRequest size={13} />} {t("repos.pr.confirm")}
            </button>
          </div>
        </div>
      )}
      {prUrl && (
        <a href={prUrl} target="_blank" rel="noreferrer" className="mt-2 flex items-center gap-1.5 text-[12.5px] text-accent hover:underline">
          <ExternalLink size={12} /> {t("repos.pr.opened")}
        </a>
      )}
      {error && <div role="alert" className="mt-2 text-[12px] text-danger">{error}</div>}
      <ConfirmDialog
        open={confirmRemove}
        title={t("repos.worktree.removeTitle")}
        body={t("repos.worktree.removeBody", { path: entry.path, branch: entry.branch })}
        confirmLabel={t("repos.worktree.remove")}
        tone="neutral"
        pending={pending === "remove"}
        onCancel={() => setConfirmRemove(false)}
        onConfirm={() => void remove()}
      />
    </div>
  );
}

/** After a thread with its own worktree is archived or deleted: offer to
 * remove the worktree or open a pull request, or keep it for later. */
export function WorktreeCleanupPrompt() {
  const [threadId, setThreadId] = useState<string | null>(null);
  const [entry, setEntry] = useState<WorktreeEntry | null>(null);
  useEffect(() => onWorktreeCleanupOffer((id) => {
    api<{ worktree: WorktreeEntry }>(`/api/repos/worktrees/${id}`)
      .then((result) => { setEntry(result.worktree); setThreadId(id); })
      .catch(() => {});
  }), []);
  useEffect(() => {
    if (!threadId) return;
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setThreadId(null); };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [threadId]);
  if (!threadId || !entry) return null;
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" data-testid="worktree-cleanup">
      <div role="dialog" aria-modal="true" aria-labelledby="worktree-cleanup-title" className="w-full max-w-[440px] rounded-2xl border border-hairline/50 bg-panel p-5 shadow-2xl">
        <h2 id="worktree-cleanup-title" className="text-[16px] font-semibold text-ink">{t("repos.cleanup.title")}</h2>
        <p className="mt-1 text-[13px] leading-relaxed text-ink-secondary">{t("repos.cleanup.body", { branch: entry.branch, path: entry.path })}</p>
        <div className="mt-4">
          <WorktreeActions threadId={threadId} initial={entry} onDone={() => setThreadId(null)} />
        </div>
        <div className="mt-4 flex justify-end">
          <button type="button" className={buttonCls} onClick={() => setThreadId(null)}>{t("repos.cleanup.keep")}</button>
        </div>
      </div>
    </div>
  );
}
