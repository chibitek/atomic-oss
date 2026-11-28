import { useCallback, useEffect, useRef, useState } from "react";
import { api, useStore } from "@/state/store";
import { t } from "@/lib/i18n";
import { Card } from "./SettingsPrimitives";
import { ConfirmDialog } from "./ConfirmDialog";
import { VaultItemForm } from "./VaultItemForm";
import type { VaultInput, VaultMetadata } from "../../shared/vault";
import { vaultCsvGroups } from "../../shared/vault-csv";

const categories = ["all", "login", "card", "contact", "apiKey"] as const;
const button = "rounded-lg bg-control px-3 py-2 text-sm text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50";

export function VaultSettings() {
  const { state } = useStore();
  const [items, setItems] = useState<VaultMetadata[]>([]);
  const [category, setCategory] = useState<typeof categories[number]>("all");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<VaultMetadata | VaultInput["kind"] | null>(null);
  const [removing, setRemoving] = useState<VaultMetadata | null>(null);
  const [imported, setImported] = useState("");
  // A picked export that has vaults, folders or tags waits here for a choice.
  const [pending, setPending] = useState<{ csv: string; groups: { name: string; count: number }[]; group: string } | null>(null);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++generation.current;
    try {
      const result = await api<{ items: VaultMetadata[] }>("/api/vault", { timeoutMs: 15_000 });
      if (current !== generation.current) return;
      setItems(result.items); setLoaded(true); setError("");
    } catch (cause) {
      if (current === generation.current) { setError(cause instanceof Error ? cause.message : t("vault.error")); setLoaded(false); }
    }
  }, []);
  useEffect(() => { void refresh(); return () => { generation.current++; }; }, [refresh]);
  async function remove() {
    if (!removing || busy) return;
    setBusy(true);
    try {
      await api(`/api/vault/${removing.id}`, { method: "DELETE", timeoutMs: 15_000 });
      setRemoving(null); await refresh();
    } catch { setError(t("vault.error")); }
    finally { setBusy(false); }
  }
  async function allowAll() {
    if (busy) return;
    setBusy(true); setImported(""); setError("");
    try {
      const result = await api<{ changed: number }>("/api/vault/allow-all-bots", { method: "POST", timeoutMs: 15_000 });
      setImported(t("vault.allowedAllBots", { count: result.changed }));
      await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : t("vault.error")); }
    finally { setBusy(false); }
  }
  async function pickCsv(file: File | undefined) {
    if (!file || busy) return;
    const csv = await file.text();
    const groups = vaultCsvGroups(csv);
    if (groups.length) { setImported(""); setError(""); setPending({ csv, groups, group: "" }); }
    else await importCsv(csv, "");
  }
  async function importCsv(csv: string, group: string) {
    setBusy(true); setImported(""); setError("");
    try {
      const result = await api<{ added: number; duplicates: number; skipped: number; needAddress?: number }>("/api/vault/import",
        { method: "POST", body: JSON.stringify({ csv, group }), timeoutMs: 60_000 });
      setPending(null);
      setImported(t("vault.imported", { added: result.added, duplicates: result.duplicates, skipped: result.skipped })
        + (result.needAddress ? ` ${t("vault.importedNeedAddress", { count: result.needAddress })}` : ""));
      await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : t("vault.error")); }
    finally { setBusy(false); }
  }
  if (editing) return <VaultItemForm item={typeof editing === "string" ? undefined : editing}
    kind={typeof editing === "string" ? editing : editing.kind} bots={state.bots}
    onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); void refresh(); }} />;
  const filtered = items.filter((item) => (category === "all" || item.kind === category)
    && [item.label, item.username ?? "", item.hints, ...item.origins].join(" ").toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  return <div className="flex flex-col gap-4" aria-busy={busy}>
    <Card title={t("vault.title")} subtitle={t("vault.description")}>
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      <div className="flex flex-wrap gap-2">
        {(["login", "card", "contact", "apiKey"] as const).map((kind) => <button key={kind} type="button" className={button}
          disabled={!loaded || busy} onClick={() => setEditing(kind)}>{t(`vault.add.${kind}`)}</button>)}
        <label className={`${button} cursor-pointer has-[:disabled]:opacity-50`}>{t("vault.importCsv")}
          <input type="file" accept=".csv,text/csv" className="sr-only" disabled={!loaded || busy}
            onChange={(event) => { void pickCsv(event.target.files?.[0]); event.target.value = ""; }} />
        </label>
        <button type="button" className={button} disabled={!loaded || busy || !items.some((item) => !item.allBots && (item.kind === "login" || item.kind === "apiKey"))}
          onClick={() => void allowAll()}>{t("vault.allowAllBots")}</button>
        <button type="button" className={button} onClick={() => void refresh()}>{t("vault.refresh")}</button>
      </div>
      <p className="mt-2 text-xs text-ink-secondary">{t("vault.importHelp")}</p>
      {pending && <div className="mt-3 flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-sm text-ink-secondary">{t("vault.importGroup")}
          <select value={pending.group} onChange={(event) => setPending({ ...pending, group: event.target.value })}
            className="rounded-lg border border-hairline bg-field px-3 py-2 text-ink">
            <option value="">{t("vault.importGroupAll")}</option>
            {pending.groups.map((group) => <option key={group.name} value={group.name}>{group.name} ({group.count})</option>)}
          </select>
        </label>
        <button type="button" className={button} disabled={busy} onClick={() => void importCsv(pending.csv, pending.group)}>{t("vault.importCsv")}</button>
        <button type="button" className={button} disabled={busy} onClick={() => setPending(null)}>{t("vault.importCancel")}</button>
      </div>}
      {imported && <p role="status" className="mt-2 text-sm text-ink">{imported}</p>}
      {!loaded && !error && <p role="status" className="mt-3 text-sm text-ink-secondary">{t("vault.loading")}</p>}
      {loaded && <>
        <div className="my-4 flex flex-wrap gap-2" role="group" aria-label={t("vault.categories")}>
          {categories.map((kind) => <button key={kind} type="button" className={button} aria-pressed={category === kind}
            onClick={() => setCategory(kind)}>{t(`vault.category.${kind}`)} {items.filter((item) => kind === "all" || item.kind === kind).length}</button>)}
        </div>
        <label className="flex flex-col gap-1 text-sm text-ink-secondary">{t("vault.search")}
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} className="rounded-lg border border-hairline bg-field px-3 py-2 text-ink" />
        </label>
        {!filtered.length && <p role="status" className="py-8 text-center text-sm text-ink-secondary">{items.length ? t("vault.noMatches") : t("vault.empty")}</p>}
        <ul className="mt-3 divide-y divide-hairline">
          {filtered.map((item) => <li key={item.id} className="flex flex-wrap items-center gap-2 py-3">
            <button type="button" onClick={() => setEditing(item)} className="min-w-0 flex-1 rounded-lg p-2 text-left text-ink hover:bg-control focus-visible:outline focus-visible:outline-accent">
              <span className="block truncate font-medium">{item.label}</span>
              <span className="block truncate text-xs text-ink-secondary">{item.username ?? (item.lastFour ? `•••• ${item.lastFour}` : t(`vault.category.${item.kind}`))}</span>
              {item.kind === "apiKey" && <span className="block text-xs text-ink-secondary">{t("vault.secretStored")}</span>}
              {item.kind === "apiKey" && !item.origins.length && <span className="block truncate text-xs text-danger">{t("vault.needsAddress")}</span>}
            </button>
            <button type="button" className={button} onClick={() => setRemoving(item)} aria-label={`${t("vault.remove")} ${item.label}`}>{t("vault.remove")}</button>
          </li>)}
        </ul>
      </>}
    </Card>
    <p className="text-xs leading-relaxed text-ink-secondary">{t("vault.privacy")}</p>
    <ConfirmDialog open={removing !== null} title={t("vault.remove")} body={t("vault.removeBody")} confirmLabel={t("vault.remove")}
      onCancel={() => setRemoving(null)} onConfirm={() => void remove()} pending={busy} />
  </div>;
}
