// Step 6 (optional, only after "I have an API key"): pay-per-use keys. Pick a
// provider, get a key from its page, paste, test, done. Keys cost per use, so
// Atomic reaches for them only after subscriptions run out, and says so with
// a notice when that happens (PayPerUseNotice).
import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { api, isElevationCancelled, useStore } from "@/state/store";
import { addProviderAccount, type ProviderRow } from "../../ProviderAccounts";
import { PresetProviderMark, ProviderMark } from "../../ProviderIcons";
import { WhatIsThis } from "../parts";
import { KeyConnectView, type KeyPhase } from "./ConnectStep";

export function payPerUseProviders(rows: readonly ProviderRow[]): ProviderRow[] {
  return rows.filter((row) => row.kind === "apiKey" && row.billing === "payPerUse");
}

export function ApiKeysStep({ onSaved }: { onSaved: () => void }) {
  const { refreshInstances } = useStore();
  const [providers, setProviders] = useState<ProviderRow[]>([]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const [phase, setPhase] = useState<KeyPhase>("entering");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string[]>([]);

  useEffect(() => {
    void api<{ providers: ProviderRow[] }>("/api/provider-accounts", { timeoutMs: 10_000 })
      .then(({ providers: rows }) => {
        const keyed = payPerUseProviders(rows);
        setProviders(keyed);
        setSaved(keyed.filter((row) => row.accounts.some((account) => account.keyConfigured)).map((row) => row.id));
      })
      .catch(() => setProviders([]));
  }, []);

  const provider = providers.find((row) => row.id === chosen) ?? null;

  const save = async () => {
    const key = value.trim();
    if (!provider || !key) return;
    setPhase("saving");
    setError(null);
    try {
      if (provider.keyTest) {
        const verdict = await api<{ ok: boolean; reason?: string }>("/api/keys/test", {
          method: "POST",
          body: JSON.stringify({ provider: provider.keyTest.provider, key, ...(provider.keyTest.url ? { url: provider.keyTest.url } : {}) }),
          timeoutMs: 30_000,
        });
        if (!verdict.ok) {
          setPhase(verdict.reason === "rejected" ? "rejected" : verdict.reason === "unreachable" ? "unreachable" : "failed");
          return;
        }
      }
      await addProviderAccount(provider, provider.label, key);
      setValue("");
      setSaved((current) => [...new Set([...current, provider.id])]);
      setPhase("tested");
      onSaved();
      await refreshInstances().catch(() => {});
    } catch (cause) {
      setError(isElevationCancelled(cause) ? null : cause instanceof Error ? cause.message : String(cause));
      setPhase(isElevationCancelled(cause) ? "entering" : "failed");
    }
  };

  return (
    <div className="flex flex-col">
      <p className="text-[14px] leading-relaxed text-ink-secondary">{t("setup.apiKeys.intro")}</p>
      <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-secondary">{t("setup.apiKeys.costs")}</p>
      <div role="radiogroup" aria-label={t("setup.apiKeys.pick")} className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
        {providers.map((row) => (
          <button
            key={row.id}
            type="button"
            role="radio"
            aria-checked={chosen === row.id}
            onClick={() => {
              setChosen(row.id);
              setValue("");
              setPhase("entering");
            }}
            className={cn(
              "flex items-center gap-2 rounded-xl border px-3 py-2.5 text-left text-[13px] transition-colors",
              chosen === row.id ? "border-accent bg-accent/10 text-ink" : "border-hairline/50 bg-card text-ink-secondary hover:bg-raised/40",
            )}
          >
            {row.icon ? <PresetProviderMark preset={row.icon} size={18} /> : <ProviderMark driverKind={row.driver} size={18} />}
            <span className="min-w-0 flex-1 truncate font-medium text-ink">{row.label}</span>
            {saved.includes(row.id) && <span className="text-[11px] text-success">{t("setup.apiKeys.saved")}</span>}
          </button>
        ))}
      </div>
      {provider && (
        <KeyConnectView
          name={provider.label}
          phase={phase}
          value={value}
          onChange={(next) => {
            setValue(next);
            if (phase !== "saving") setPhase("entering");
          }}
          onSave={() => void save()}
          keyUrl={provider.keyUrl}
          error={error}
        />
      )}
      <WhatIsThis>
        <p>{t("setup.apiKeys.what1")}</p>
        <p>{t("setup.apiKeys.what2")}</p>
      </WhatIsThis>
    </div>
  );
}
