// The key field on a key-only engine's card (Ollama Cloud, Mistral, the
// OpenAI-compatible connection): nothing to install and no Terminal, just a
// masked key, a Team/Personal choice, Save, Test, and a Get a key link.
// Team keys and personal keys live in separate secure-store entries
// (src/lib/engine-key.ts); the field never shows or logs a saved key.
import { useCallback, useEffect, useState } from "react";
import { Check, ExternalLink, Loader2 } from "lucide-react";
import { api, isElevationCancelled, useStore, type InstanceInfo } from "@/state/store";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import {
  keyRoute, keySaved, keySettingsTarget, keyTestRequest, personalProviderFor, saveEngineKey, validateApiKey,
  type KeyAccount, type KeyScope, type KeySection,
} from "@/lib/engine-key";
import { OpenAiCompatTeamIds } from "./ApiKeys";

const REASON: Record<"empty" | "spaces" | "short" | "long", LocaleKey> = {
  empty: "engineKey.invalid.empty",
  spaces: "engineKey.invalid.spaces",
  short: "engineKey.invalid.short",
  long: "engineKey.invalid.long",
};

const TAB_LABEL: Record<string, LocaleKey> = {
  engines: "settings.aiProviders.subscriptions",
  connections: "settings.aiProviders.keys",
};

/** The Team/Personal choice starts where the engine itself stands. */
export function initialKeyScope(instance: Pick<InstanceInfo, "owner">, personalAllowed: boolean): KeyScope {
  return personalAllowed && instance.owner === "personal" ? "personal" : "team";
}

export function EngineKeyPanel({ instance, keySpec }: {
  instance: InstanceInfo;
  keySpec: { config: KeySection; url: string };
}) {
  const { state, dispatch, refreshInstances } = useStore();
  const section = keySpec.config;
  const compatUrl = state.config?.openaiCompat?.url;
  const personalProvider = personalProviderFor(section, compatUrl);
  const [scope, setScope] = useState<KeyScope>(() => initialKeyScope(instance, Boolean(personalProvider)));
  const [accounts, setAccounts] = useState<KeyAccount[]>([]);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [verdict, setVerdict] = useState<string | null>(null);

  const loadAccounts = useCallback(async () => {
    if (!personalProvider) return;
    try {
      const listing: { providers?: Array<{ id: string; accounts?: KeyAccount[] }> } = await api("/api/provider-accounts");
      setAccounts(listing.providers?.find((provider) => provider.id === personalProvider)?.accounts ?? []);
    } catch {
      setAccounts([]);
    }
  }, [personalProvider]);
  useEffect(() => { void loadAccounts(); }, [loadAccounts]);

  const route = keyRoute({ scope, section, accounts, compatUrl, providerLabel: instance.displayName });
  const saved = keySaved(route, state.config, accounts);
  const target = keySettingsTarget(section);

  const save = async () => {
    if (busy) return;
    const check = validateApiKey(value);
    if (!check.ok) { setError(t(REASON[check.reason])); return; }
    setBusy("save");
    setError(null);
    setVerdict(null);
    try {
      const result = await saveEngineKey(route, check.key, {
        setCredential: window.ogb?.setCredential,
        setInstanceKey: window.ogb?.setInstanceKey,
        api,
      });
      if (result.config) dispatch({ type: "configStatus", config: result.config });
      setValue("");
      await loadAccounts();
      await Promise.resolve(refreshInstances()).catch(() => {});
      setVerdict(t(route.scope === "team" ? "engineKey.savedTeam" : "engineKey.savedPersonal"));
    } catch (cause) {
      if (isElevationCancelled(cause)) return;
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const test = async () => {
    if (busy) return;
    const draft = value.trim() ? validateApiKey(value) : null;
    if (draft && !draft.ok) { setError(t(REASON[draft.reason])); return; }
    setBusy("test");
    setError(null);
    setVerdict(null);
    try {
      const request = keyTestRequest(route, section, draft?.ok ? draft.key : "");
      const result = await api(request.path, { method: "POST", body: JSON.stringify(request.body) });
      setVerdict(result.ok ? t("engineKey.testOk") : result.reason === "rejected" ? t("keys.testRejected")
        : result.reason === "unreachable" ? t("keys.testUnreachable") : t("keys.testUnexpected", { status: String(result.status ?? "?") }));
    } catch (cause) {
      setVerdict(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const scopeButton = (option: KeyScope) => (
    <button type="button" key={option} role="radio" aria-checked={scope === option} disabled={busy !== null}
      onClick={() => { setScope(option); setVerdict(null); setError(null); }}
      className={cn("rounded-md px-2.5 py-1 text-[12px]", scope === option ? "bg-raised text-ink shadow-sm" : "text-ink-secondary hover:text-ink")}>
      {t(option === "team" ? "engineKey.scope.team" : "engineKey.scope.personal")}
    </button>
  );

  return (
    <div className="mt-3 space-y-2" data-engine-key={section}>
      {personalProvider && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[12px] text-ink-secondary">{t("engineKey.scope.label")}</span>
          <div role="radiogroup" aria-label={t("engineKey.scope.label")} className="flex rounded-lg bg-inset p-0.5">
            {scopeButton("team")}
            {scopeButton("personal")}
          </div>
        </div>
      )}
      <p className="text-[11.5px] leading-relaxed text-ink-secondary">
        {t(route.scope === "team" ? "engineKey.scope.teamHint" : "engineKey.scope.personalHint")}
      </p>
      <div className="flex gap-2">
        <input
          type="password"
          value={value}
          onChange={(event) => { setValue(event.target.value); setVerdict(null); setError(null); }}
          onKeyDown={(event) => { if (event.key === "Enter") void save(); }}
          disabled={busy !== null}
          placeholder={saved ? t("keys.replace") : t("engineKey.placeholder", { name: instance.displayName })}
          aria-label={t("engineKey.aria", { name: instance.displayName })}
          autoComplete="off"
          spellCheck={false}
          className="w-full rounded-lg border border-hairline/40 bg-inset px-3 py-2 text-[13px] text-ink placeholder:text-ink-secondary focus:border-hairline focus:outline-none"
        />
        <button type="button" onClick={() => void save()} disabled={busy !== null || !value.trim()}
          className="flex w-[72px] shrink-0 items-center justify-center gap-1.5 rounded-lg bg-accent py-2 text-[13px] font-semibold text-white hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50">
          {busy === "save" ? <Loader2 size={13} className="animate-spin" /> : <><Check size={13} />{t("common.save")}</>}
        </button>
        {(saved || value.trim()) && (
          <button type="button" onClick={() => void test()} disabled={busy !== null}
            className="shrink-0 rounded-lg border border-hairline/40 px-3 py-2 text-[13px] text-ink-secondary hover:bg-raised/50 hover:text-ink disabled:opacity-50">
            {busy === "test" ? t("keys.testing") : t("keys.test")}
          </button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
        <span className={cn(saved ? "text-success" : "text-ink-secondary")}>
          {t(saved ? (route.scope === "team" ? "engineKey.teamSaved" : "engineKey.personalSaved") : "engineKey.none")}
        </span>
        <a href={keySpec.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-accent hover:underline">
          {t("engineKey.getKey")} <ExternalLink size={11} aria-hidden="true" />
        </a>
        <button type="button" onClick={() => dispatch({ type: "toggleAppSettings", open: true, section: target.section, focus: target.focus })}
          className="font-medium text-accent hover:underline">
          {t("engineKey.allKeys", { tab: t(TAB_LABEL[target.section]!) })}
        </button>
      </div>
      {section === "openaiCompat" && route.scope === "team" && <OpenAiCompatTeamIds />}
      {error && <p role="alert" className="text-[12px] text-danger">{error}</p>}
      {verdict && <p role="status" className="text-[12px] text-ink-secondary">{verdict}</p>}
    </div>
  );
}
