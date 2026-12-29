import { useCallback, useEffect, useState } from "react";

import { t } from "@/lib/i18n";
import { isDesktopPairingLink } from "@/lib/companion-pairing";
import { api } from "@/state/store";
import { Card, SettingRow, Switch } from "./SettingsPrimitives";

/** GET /api/mesh/link (server/linked-chibis.ts). Never carries the token. */
export interface LinkedDesktopState {
  link: { endpoint: string; deviceId: string; orchestratorName: string; linkedAt: number; enabled: boolean; scope: string } | null;
  status: { connected: boolean; error?: string; lastTaskAt?: number };
}

const button = "rounded-md bg-accent px-3 py-1.5 text-[13px] font-medium text-accent-ink disabled:opacity-50";
const quiet = "rounded-md border border-line px-3 py-1.5 text-[13px] text-ink hover:bg-surface disabled:opacity-50";
const inputClass = "w-full rounded-lg border border-hairline/40 bg-inset px-3 py-2 text-[13px] text-ink placeholder:text-ink-secondary focus:border-hairline focus:outline-none";

/** Settings → Remote access: let another of your desktops' Chibi hand tasks
 * to this one. The task runs here, on this Chibi and its models, inside the
 * scope written below; the other desktop only sees the result. */
export function LinkedDesktopSection() {
  const [state, setState] = useState<LinkedDesktopState | null>(null);
  const [link, setLink] = useState("");
  const [scope, setScope] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await api<LinkedDesktopState>("/api/mesh/link");
      setState(next);
      if (next.link) setScope((current) => current || next.link!.scope);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 5_000);
    return () => clearInterval(timer);
  }, [load]);

  const act = async (work: () => Promise<LinkedDesktopState>) => {
    setBusy(true);
    setError(null);
    try {
      setState(await work());
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };
  // A Tailscale address needs the six-digit code from the other desktop's
  // pairing page; a chibi://pair link already carries its token.
  const needsCode = link.trim() !== "" && !isDesktopPairingLink(link);
  const linkNow = () => act(() => api<LinkedDesktopState>("/api/mesh/link", { method: "POST", body: JSON.stringify({ link: link.trim(), ...(needsCode ? { code } : {}), ...(scope.trim() ? { scope: scope.trim() } : {}) }) }));
  const patch = (body: { enabled?: boolean; scope?: string }) => act(() => api<LinkedDesktopState>("/api/mesh/link", { method: "PATCH", body: JSON.stringify(body) }));
  const unlink = () => act(() => api<LinkedDesktopState>("/api/mesh/link", { method: "DELETE" }));

  // Only this desktop's owner gets an answer from /api/mesh/link; on a
  // browser page served to anyone else the card stays hidden.
  if (!state) return null;
  const linked = state.link;
  return (
    <Card title={t("settings.linkedDesktop.title")} subtitle={t("settings.linkedDesktop.subtitle")}>
      {linked ? (
        <>
          <SettingRow
            title={t("settings.linkedDesktop.linkedTo", { name: linked.orchestratorName })}
            subtitle={state.status.connected
              ? t("settings.linkedDesktop.connected")
              : state.status.error ?? t("settings.linkedDesktop.waiting")}
          >
            <div className="flex items-center gap-3">
              <Switch
                checked={linked.enabled}
                disabled={busy}
                aria-label={t("settings.linkedDesktop.takeTasks")}
                onClick={() => void patch({ enabled: !linked.enabled })}
              />
              <button type="button" className={quiet} disabled={busy} onClick={() => void unlink()}>
                {t("settings.linkedDesktop.unlink")}
              </button>
            </div>
          </SettingRow>
          <SettingRow title={t("settings.linkedDesktop.scope")} subtitle={t("settings.linkedDesktop.scopeHint")}>
            <div className="flex w-full max-w-md flex-col items-end gap-2">
              <textarea className={inputClass} rows={3} maxLength={400} value={scope} onChange={(event) => setScope(event.target.value)} />
              <button type="button" className={quiet} disabled={busy || !scope.trim() || scope.trim() === linked.scope} onClick={() => void patch({ scope: scope.trim() })}>
                {t("settings.linkedDesktop.saveScope")}
              </button>
            </div>
          </SettingRow>
        </>
      ) : (
        <div className="space-y-2 px-4 py-3">
          <input className={inputClass} placeholder={t("settings.linkedDesktop.linkPlaceholder")} value={link} onChange={(event) => setLink(event.target.value)} />
          {needsCode && (
            <input className={`${inputClass} max-w-40 font-mono tracking-[0.2em]`} placeholder="000000" inputMode="numeric" autoComplete="one-time-code" aria-label={t("settings.linkedDesktop.code")}
              value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} />
          )}
          <textarea className={inputClass} rows={2} maxLength={400} placeholder={t("settings.linkedDesktop.scopePlaceholder")} value={scope} onChange={(event) => setScope(event.target.value)} />
          <div className="flex justify-end">
            <button type="button" className={button} disabled={busy || !link.trim() || (needsCode && code.length !== 6)} onClick={() => void linkNow()}>
              {t("settings.linkedDesktop.link")}
            </button>
          </div>
        </div>
      )}
      {error && <p className="px-4 pb-3 text-[12px] text-danger">{error}</p>}
    </Card>
  );
}
