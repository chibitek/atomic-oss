// Add a GitHub Copilot account with a device code instead of a key
// (server/drivers/github-copilot.ts).
import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";

import { api } from "@/state/store";
import { t } from "@/lib/i18n";
import { saveKey } from "@/lib/save-instance-key";
import type { EngineOwner } from "../../shared/personal-bot";
import { OwnerChoice } from "./OwnerChoice";

const inputClass = "w-full rounded-lg border border-hairline/40 bg-inset px-3 py-2 text-[13px] text-ink placeholder:text-ink-secondary focus:border-hairline focus:outline-none disabled:opacity-50";
const quietButton = "rounded-lg border border-hairline/40 px-3 py-1.5 text-[12px] text-ink-secondary hover:bg-raised/50 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50";

interface DeviceCode { flowId: string; userCode: string; verificationUri: string; interval: number }

/** GitHub Copilot: a device code instead of a key. Three short steps: name
 * the account, type the code on GitHub, come back. The token GitHub returns
 * is kept like a pasted key (sealed by the desktop app when it can). */
export function DeviceSignInForm({ provider, onDone, onCancel }: { provider: { id: string }; onDone: () => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState("");
  const [owner, setOwner] = useState<EngineOwner>("company");
  const [code, setCode] = useState<DeviceCode | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The poll reads the latest answers without restarting its timer.
  const latest = useRef({ name, owner, onDone });
  latest.current = { name, owner, onDone };

  useEffect(() => {
    if (!code) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wait = Math.max(code.interval, 1) * 1000;
    const poll = async () => {
      if (stopped) return;
      try {
        const sealed = Boolean(window.ogb?.setInstanceKey);
        const result: { state: string; error?: string; interval?: number; instanceId?: string; key?: string } = await api(
          `/api/provider-accounts/device/${encodeURIComponent(code.flowId)}`,
          { method: "POST", body: JSON.stringify({ displayName: latest.current.name.trim(), owner: latest.current.owner, ...(sealed ? { sealed: true } : {}) }) },
        );
        if (stopped) return;
        if (result.state === "pending") {
          if (result.interval) wait = result.interval * 1000;
          timer = setTimeout(() => void poll(), wait);
          return;
        }
        if (result.state === "failed") {
          setCode(null);
          setError(result.error ?? t("copilotSignIn.failed"));
          return;
        }
        if (result.instanceId && result.key) await saveKey(result.instanceId, result.key);
        await latest.current.onDone();
      } catch (cause) {
        if (stopped) return;
        setCode(null);
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    };
    timer = setTimeout(() => void poll(), wait);
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }, [code]);

  const start = async () => {
    if (busy || !name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const started: DeviceCode = await api("/api/provider-accounts/device", { method: "POST", body: JSON.stringify({ provider: provider.id }) });
      setCode(started);
      window.open(started.verificationUri, "_blank", "noopener,noreferrer");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!code) return;
    try { await navigator.clipboard.writeText(code.userCode); setCopied(true); } catch { /* the code stays on screen */ }
  };

  return (
    <form className="mt-3 flex flex-col gap-2 rounded-xl border border-hairline/40 p-3" data-device-sign-in={provider.id}
      onSubmit={(event) => { event.preventDefault(); void start(); }}>
      {!code ? (
        <>
          <label className="flex flex-col gap-1 text-[12px] text-ink-secondary">
            {t("providerAccounts.name")}
            <input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} required disabled={busy}
              placeholder={t("providerAccounts.namePlaceholder")} className={inputClass} />
          </label>
          <OwnerChoice value={owner} onChange={setOwner} disabled={busy} />
          <p className="text-[12px] leading-relaxed text-ink-secondary">{t("copilotSignIn.how")}</p>
        </>
      ) : (
        <div className="flex flex-col items-start gap-2" role="status" aria-live="polite">
          <p className="text-[12px] text-ink-secondary">{t("copilotSignIn.typeCode")}</p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="rounded-lg bg-inset px-3 py-1.5 font-mono text-[18px] font-semibold tracking-[0.2em] text-ink" data-device-code>{code.userCode}</code>
            <button type="button" onClick={() => void copy()} className={quietButton}>{t(copied ? "copilotSignIn.copied" : "copilotSignIn.copy")}</button>
            <a href={code.verificationUri} target="_blank" rel="noopener noreferrer" className="text-[12px] text-accent hover:underline">{t("copilotSignIn.open")}</a>
          </div>
          <p className="flex items-center gap-1.5 text-[12px] text-ink-secondary"><Loader2 size={12} className="animate-spin" aria-hidden="true" />{t("copilotSignIn.waiting")}</p>
        </div>
      )}
      {error && <p role="alert" className="text-[12px] text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={() => { setCode(null); onCancel(); }} className="rounded-lg px-3 py-1.5 text-[12px] text-ink-secondary hover:bg-raised/50">
          {t("common.cancel")}
        </button>
        {!code && (
          <button type="submit" disabled={busy || !name.trim()} data-device-start
            className="flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50">
            {busy && <Loader2 size={13} className="animate-spin" />}
            {t("copilotSignIn.start")}
          </button>
        )}
      </div>
    </form>
  );
}

