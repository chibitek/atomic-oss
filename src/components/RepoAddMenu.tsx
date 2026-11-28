// Adding a repo from the picker itself, with no Settings detour: one already
// in your repos, one found under the clone folder (~/repos) that is not
// added yet, or one cloned from the signed-in GitHub account. The server
// registers and (for a thread) links; this only shows the choices.
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

import { api } from "@/state/store";
import { t } from "@/lib/i18n";
import { shortPath } from "@/lib/short-path";
import type { Repo } from "@/lib/repos";
import { useDesktopCapabilities } from "./DesktopCapabilities";

type Discovered = { name: string; path: string; repoId?: string };
type GitHubRepo = { nameWithOwner: string; description: string | null; private: boolean; repoId?: string };
type CloneJob = { nameWithOwner: string; state: "cloning" | "done" | "failed"; repoId?: string; error?: string };

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const selectCls = "min-w-0 flex-1 rounded-lg border border-hairline/40 bg-inset px-2.5 py-1.5 text-[13px] text-ink focus:outline-none";

export function RepoAddMenu({ repos, ids, threadId, disabled, onPick, onError }: {
  repos: Repo[];
  ids: string[];
  /** Set from a thread's picker: a clone links itself to the thread when it finishes. */
  threadId?: string;
  disabled?: boolean;
  onPick: (repoId: string) => void;
  onError: (text: string | null) => void;
}) {
  const home = useDesktopCapabilities().capabilities.host.homeDir;
  const [found, setFound] = useState<{ folder: string; repos: Discovered[] } | null>(null);
  const [github, setGithub] = useState<{ repos: GitHubRepo[]; clones: CloneJob[] } | null>(null);
  const [githubOpen, setGithubOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState("");

  useEffect(() => {
    api<{ folder: string; repos: Discovered[] }>("/api/repos/discover").then(setFound).catch(() => setFound({ folder: "", repos: [] }));
  }, []);

  const loadGithub = async () => {
    setLoading(true);
    try {
      setGithub(await api<{ repos: GitHubRepo[]; clones: CloneJob[] }>("/api/repos/github"));
      onError(null);
    } catch (cause) {
      onError(errorText(cause));
    } finally {
      setLoading(false);
    }
  };

  // A clone outlives the request: poll until it is done, then offer the repo
  // where no thread took it already.
  const cloning = github?.clones.some((job) => job.state === "cloning") ?? false;
  useEffect(() => {
    if (!cloning) return;
    const timer = setInterval(() => void loadGithub(), 2000);
    return () => clearInterval(timer);
  }, [cloning]);
  useEffect(() => {
    if (threadId) return;
    const done = github?.clones.find((job) => job.state === "done" && job.repoId && !ids.includes(job.repoId));
    if (done?.repoId) onPick(done.repoId);
  }, [github, threadId, ids]);

  const registeredPaths = new Set(repos.map((repo) => repo.path));
  const addable = repos.filter((repo) => !ids.includes(repo.id));
  const discovered = (found?.repos ?? []).filter((repo) => !repo.repoId && !registeredPaths.has(repo.path));

  const choose = async (value: string) => {
    onError(null);
    if (value === "github") { setGithubOpen(true); if (!github) await loadGithub(); return; }
    if (value.startsWith("id:")) { onPick(value.slice(3)); return; }
    if (!value.startsWith("path:")) return;
    try {
      const added = await api<{ repo: Repo }>("/api/repos", { method: "POST", body: JSON.stringify({ path: value.slice(5) }) });
      onPick(added.repo.id);
    } catch (cause) {
      onError(errorText(cause));
    }
  };

  const clone = async (repo: GitHubRepo) => {
    if (repo.repoId) { onPick(repo.repoId); return; }
    onError(null);
    try {
      const started = await api<{ job: CloneJob }>("/api/repos/github/clone", { method: "POST", body: JSON.stringify({ nameWithOwner: repo.nameWithOwner, ...(threadId ? { threadId } : {}) }) });
      setGithub((current) => current && { ...current, clones: [...current.clones.filter((job) => job.nameWithOwner !== repo.nameWithOwner), started.job] });
    } catch (cause) {
      onError(errorText(cause));
    }
  };

  const jobFor = (name: string) => github?.clones.find((job) => job.nameWithOwner === name);
  const needle = filter.trim().toLowerCase();
  const shown = (github?.repos ?? []).filter((repo) => !needle || repo.nameWithOwner.toLowerCase().includes(needle) || (repo.description ?? "").toLowerCase().includes(needle)).slice(0, 50);

  return (
    <div className="min-w-0 flex-1">
      <select className={selectCls} value="" disabled={disabled} aria-label={t("repos.picker.add")} onChange={(event) => void choose(event.target.value)}>
        <option value="">{t("repos.picker.add")}</option>
        {addable.length > 0 && (
          <optgroup label={t("repos.picker.yours")}>
            {addable.map((repo) => <option key={repo.id} value={`id:${repo.id}`}>{repo.name}</option>)}
          </optgroup>
        )}
        {discovered.length > 0 && found && (
          <optgroup label={t("repos.picker.inFolder", { folder: shortPath(found.folder, home) })}>
            {discovered.map((repo) => <option key={repo.path} value={`path:${repo.path}`}>{repo.name}</option>)}
          </optgroup>
        )}
        <option value="github">{t("repos.picker.github")}</option>
      </select>
      {githubOpen && (
        <div className="mt-2 rounded-lg border border-hairline/40 bg-inset p-2" data-testid="repo-github-panel">
          <div className="flex items-center gap-2">
            <input className="min-w-0 flex-1 rounded-md border border-hairline/40 bg-panel px-2 py-1 text-[12.5px] text-ink focus:outline-none" value={filter}
              placeholder={t("repos.picker.githubFilter")} aria-label={t("repos.picker.githubFilter")} onChange={(event) => setFilter(event.target.value)} />
            {loading && <Loader2 size={14} className="animate-spin text-ink-secondary" />}
            <button type="button" className="text-[12px] text-ink-secondary hover:text-ink" onClick={() => setGithubOpen(false)}>{t("common.close")}</button>
          </div>
          <ul className="mt-2 max-h-56 space-y-0.5 overflow-y-auto">
            {shown.map((repo) => {
              const job = jobFor(repo.nameWithOwner);
              return (
                <li key={repo.nameWithOwner}>
                  <button type="button" disabled={disabled || job?.state === "cloning"} onClick={() => void clone(repo)}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left hover:bg-raised disabled:opacity-60">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12.5px] text-ink">{repo.nameWithOwner}</span>
                      {(job?.state === "failed" ? job.error : repo.description) && (
                        <span className={job?.state === "failed" ? "block truncate text-[11px] text-danger" : "block truncate text-[11px] text-ink-secondary"}>
                          {job?.state === "failed" ? job.error : repo.description}
                        </span>
                      )}
                    </span>
                    {job?.state === "cloning" ? <Loader2 size={13} className="shrink-0 animate-spin text-ink-secondary" />
                      : (repo.repoId || job?.state === "done") ? <span className="shrink-0 text-[11px] text-ink-secondary">{t("repos.picker.githubCloned")}</span>
                        : <span className="shrink-0 text-[11px] text-ink-secondary">{t("repos.picker.githubClone")}</span>}
                  </button>
                </li>
              );
            })}
            {github && shown.length === 0 && !loading && <li className="px-2 py-1 text-[12px] text-ink-secondary">{t("repos.picker.githubEmpty")}</li>}
          </ul>
          <div className="mt-1 px-2 text-[11px] text-ink-secondary">{t("repos.picker.githubHint")}</div>
        </div>
      )}
    </div>
  );
}
