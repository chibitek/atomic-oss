// The extra boxes some providers need on their add form: the account's own
// address (an Azure resource, an AWS Region, a Google Cloud project) and the
// model or deployment name. Each box shows an example to copy the shape from.
import { t } from "@/lib/i18n";

export type SetupAsk = { url?: { example: string; pattern: string }; model?: { example: string; required?: true } };
export type SetupValue = { url: string; model: string };

const inputClass = "w-full rounded-lg border border-hairline/40 bg-inset px-3 py-2 text-[13px] text-ink placeholder:text-ink-secondary focus:border-hairline focus:outline-none disabled:opacity-50";
const cleanUrl = (url: string) => url.trim().replace(/\/+$/, "");

/** Whether every box the provider asks for is filled in the right shape. */
export const setupReady = (ask: SetupAsk | undefined, value: SetupValue): boolean =>
  (!ask?.url || new RegExp(ask.url.pattern).test(cleanUrl(value.url))) && (!ask?.model?.required || value.model.trim() !== "");

/** The add request's url and model, only for the boxes the provider asks for. */
export const setupBody = (ask: SetupAsk | undefined, value: SetupValue): { url?: string; model?: string } => ({
  ...(ask?.url ? { url: cleanUrl(value.url) } : {}),
  ...(ask?.model && value.model.trim() ? { model: value.model.trim() } : {}),
});

export function SetupFields({ ask, value, onChange, disabled }: { ask?: SetupAsk; value: SetupValue; onChange: (next: SetupValue) => void; disabled: boolean }) {
  if (!ask) return null;
  const badUrl = ask.url && value.url.trim() !== "" && !new RegExp(ask.url.pattern).test(cleanUrl(value.url));
  return (
    <>
      {ask.url && (
        <label className="flex flex-col gap-1 text-[12px] text-ink-secondary">
          {t("accountSetup.address")}
          <input value={value.url} onChange={(event) => onChange({ ...value, url: event.target.value })} disabled={disabled} required
            placeholder={ask.url.example} spellCheck={false} aria-invalid={badUrl || undefined} className={inputClass} />
          <span className={badUrl ? "text-danger" : undefined}>{t(badUrl ? "accountSetup.badAddress" : "accountSetup.addressHint", { example: ask.url.example })}</span>
        </label>
      )}
      {ask.model && (
        <label className="flex flex-col gap-1 text-[12px] text-ink-secondary">
          {t("accountSetup.model")}
          <input value={value.model} onChange={(event) => onChange({ ...value, model: event.target.value })} disabled={disabled} required={ask.model.required}
            placeholder={ask.model.example} spellCheck={false} className={inputClass} />
          <span>{t(ask.model.required ? "accountSetup.modelHintRequired" : "accountSetup.modelHint", { example: ask.model.example })}</span>
        </label>
      )}
    </>
  );
}
