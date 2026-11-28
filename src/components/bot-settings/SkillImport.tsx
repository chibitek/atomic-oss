import { useEffect, useId, useRef, useState } from "react";
import { useBotEditor } from "./BotEditorContext";
import { inputCls } from "./field";

export function SkillImport({ botId, onImported }: { botId: string; onImported: () => Promise<void> }) {
  const { request: api } = useBotEditor();
  const [file, setFile] = useState<File | null>(null);
  const [source, setSource] = useState("");
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const fieldId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const active = useRef(true);
  const pending = useRef(false);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);

  const importSkill = async (selected: File | string) => {
    if (pending.current) return;
    pending.current = true;
    setImporting(true);
    setError("");
    setMessage("");
    try {
      if (typeof selected !== "string" && (!/\.md$/i.test(selected.name) || selected.size === 0 || selected.size > 256 * 1024)) {
        throw new Error("Choose a non-empty Markdown (.md) skill file, up to 256 KiB.");
      }
      const body = typeof selected === "string"
        ? { source: selected.trim() }
        : { file: { name: selected.name, text: await selected.text() } };
      if (!active.current) return;
      const result = await api<{ installed?: unknown[]; errors?: string[] }>(`/api/bots/${botId}/skills`, {
        method: "POST", body: JSON.stringify(body),
      });
      if (!active.current) return;
      const count = (result.installed ?? []).length;
      setMessage(`Imported ${count} skill${count === 1 ? "" : "s"}. Review and enable below.`);
      setError((result.errors ?? []).join("; "));
      setFile(null);
      setSource("");
      if (fileInput.current) fileInput.current.value = "";
      await onImported();
    } catch (cause) {
      if (active.current) setError(cause instanceof Error ? cause.message : "Could not import that skill.");
    } finally {
      pending.current = false;
      if (active.current) setImporting(false);
    }
  };
  const buttonCls = "shrink-0 rounded-lg bg-control px-3 py-2 text-[13px] text-ink hover:bg-raised-hover disabled:opacity-50";
  return (
    <div className="mt-3 space-y-2" aria-busy={importing}>
      <form className="flex flex-wrap items-center gap-2" onSubmit={event => { event.preventDefault(); if (file) void importSkill(file); }}>
        <input ref={fileInput} type="file" accept=".md,text/markdown" aria-label="Choose a skill file" disabled={importing}
          aria-describedby={`${fieldId}-hint${error ? ` ${fieldId}-error` : ""}`} aria-invalid={!!error}
          className="min-w-0 flex-1 text-[12px] text-ink file:mr-2 file:rounded-lg file:border-0 file:bg-control file:px-3 file:py-2 file:text-ink"
          onChange={event => { setFile(event.target.files?.[0] ?? null); setError(""); setMessage(""); }} />
        <button type="submit" disabled={importing || !file} className={buttonCls}>{importing ? "Importing…" : "Import file"}</button>
      </form>
      <p id={`${fieldId}-hint`} className="text-[11.5px] text-ink-secondary">Choose SKILL.md or another Markdown skill file to import. Maximum 256 KiB.</p>
      <details>
        <summary className="cursor-pointer text-[12px] text-ink-secondary">Import from GitHub instead</summary>
        <form className="mt-2 flex items-center gap-2" onSubmit={event => { event.preventDefault(); if (source.trim()) void importSkill(source); }}>
          <input className={inputCls} placeholder="owner/repo or GitHub skill URL" aria-label="Import a skill from GitHub"
            aria-describedby={error ? `${fieldId}-error` : undefined} aria-invalid={!!error}
            disabled={importing} value={source} onChange={event => { setSource(event.target.value); setError(""); }} />
          <button type="submit" disabled={importing || !source.trim()} className={buttonCls}>Import</button>
        </form>
      </details>
      {message && <div role="status" className="text-[12px] text-ink-secondary">{message}</div>}
      {error && <div id={`${fieldId}-error`} role="alert" className="text-[12px] text-danger">{error}</div>}
    </div>
  );
}
