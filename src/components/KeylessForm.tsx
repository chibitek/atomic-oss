// Add a provider that needs no pasted key. Pollinations (free, no sign-up)
// stays off until the person adds it here. A free provider shows the one
// warning and does not wait for a checkbox.
// Vertex AI borrows this computer's gcloud sign-in and asks for its project
// address instead.
import { useState } from "react";
import { Loader2, ShieldAlert } from "lucide-react";

import { api } from "@/state/store";
import { t } from "@/lib/i18n";
import type { EngineOwner } from "../../shared/personal-bot";
import { FREE_SESSION_WARNING } from "../../shared/engine-tiers";
import { OwnerChoice } from "./OwnerChoice";
import { SetupFields, setupBody, setupReady, type SetupAsk, type SetupValue } from "./SetupFields";

const inputClass = "w-full rounded-lg border border-hairline/40 bg-inset px-3 py-2 text-[13px] text-ink placeholder:text-ink-secondary focus:border-hairline focus:outline-none disabled:opacity-50";

export function KeylessForm({ provider, onDone, onCancel }: { provider: { id: string; label: string; billing?: string; setup?: SetupAsk }; onDone: () => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState(provider.label);
  const [owner, setOwner] = useState<EngineOwner>("company");
  const isFree = provider.billing === "free";
  // A provider with no billing line still asks before it may keep prompts.
  // A free provider does not: the warning is the sentence, and Add stays on.
  const mustAccept = provider.billing === undefined;
  const [accepted, setAccepted] = useState(!mustAccept);
  const [setup, setSetup] = useState<SetupValue>({ url: "", model: provider.setup?.model?.example ?? "" });
  const ready = Boolean(name.trim()) && accepted && setupReady(provider.setup, setup);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (busy || !ready) return;
    setBusy(true);
    setError(null);
    try {
      await api("/api/provider-accounts", { method: "POST", body: JSON.stringify({ provider: provider.id, displayName: name.trim(), owner, ...setupBody(provider.setup, setup) }) });
      await onDone();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="mt-3 flex flex-col gap-3 rounded-xl border border-hairline/40 p-3" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <div role="note" className="flex gap-2 rounded-lg bg-inset p-2.5 text-[12px] leading-relaxed text-ink">
        <ShieldAlert size={16} className="mt-0.5 shrink-0 text-warning" aria-hidden />
        <div className="flex flex-col gap-1">
          <p className="font-medium">{isFree ? FREE_SESSION_WARNING : t(mustAccept ? "keyless.warningTitle" : "keyless.gcloudTitle")}</p>
          {!isFree && <p className="text-ink-secondary">{t(mustAccept ? "keyless.warningBody" : "keyless.gcloudBody")}</p>}
        </div>
      </div>
      <label className="flex flex-col gap-1 text-[12px] text-ink-secondary">
        {t("providerAccounts.name")}
        <input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} required disabled={busy} className={inputClass} />
      </label>
      <SetupFields ask={provider.setup} value={setup} onChange={setSetup} disabled={busy} />
      <OwnerChoice value={owner} onChange={setOwner} disabled={busy} />
      {mustAccept && <label className="flex items-start gap-2 text-[12px] text-ink">
        <input type="checkbox" checked={accepted} onChange={(event) => setAccepted(event.target.checked)} disabled={busy} className="mt-0.5" />
        {t("keyless.accept")}
      </label>}
      {error && <p role="alert" className="text-[12px] text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} disabled={busy} className="rounded-lg px-3 py-1.5 text-[12px] text-ink-secondary hover:bg-raised/50 disabled:opacity-50">
          {t("common.cancel")}
        </button>
        <button type="submit" disabled={busy || !ready}
          className="flex items-center gap-1.5 rounded-lg bg-raised px-3 py-1.5 text-[12px] text-ink hover:bg-raised-hover disabled:opacity-50">
          {busy && <Loader2 size={13} className="animate-spin" />}
          {t("providerAccounts.add")}
        </button>
      </div>
    </form>
  );
}
