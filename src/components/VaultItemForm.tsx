import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "@/state/store";
import { t } from "@/lib/i18n";
import { VaultAuthFields } from "./VaultAuthFields";
import { Card } from "./SettingsPrimitives";
import type { VaultInput, VaultMetadata } from "../../shared/vault";

const addressFields = ["name", "line1", "line2", "city", "region", "postalCode", "country"] as const;
const inputClass = "w-full rounded-lg border border-hairline bg-field px-3 py-2 text-sm text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent";
function localDate(value: number | null | undefined) {
  if (!value) return "";
  const date = new Date(value);
  return new Date(value - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function VaultItemForm({ kind, item, bots, onCancel, onSaved }: {
  kind: VaultInput["kind"]; item?: VaultMetadata; bots: { id: string; name: string }[];
  onCancel: () => void; onSaved: () => void;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [replacingSecret, setReplacingSecret] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { form.current?.querySelector("input")?.focus(); }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const value = (name: string) => String(data.get(name) ?? "");
    const expires = value("expiresAt");
    const common = { kind, label: value("label"), hints: value("hints"), botIds: data.getAll("botIds").map(String), allBots: data.get("allBots") === "on", expiresAt: expires ? new Date(expires).getTime() : null };
    const address = Object.fromEntries(addressFields.map((key) => [key, value(key)]));
    const origins = value("origins").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const payload = kind === "login"
      ? { ...common, website: value("website"), username: value("username"), ...(!item || value("password") ? { password: value("password") } : {}) }
      : kind === "card"
      ? { ...common, origins, billing: address, expiryMonth: Number(value("expiryMonth")), expiryYear: Number(value("expiryYear")), ...(!item || value("number") ? { number: value("number").replace(/\s|-/g, "") } : {}) }
      : kind === "apiKey"
      ? { ...common, origins, authMode: value("authMode"), header: value("header"), prefix: value("prefix"), ...((!item || replacingSecret) && value("secret").trim() ? { secret: value("secret").trim() } : {}) }
      : { ...common, origins, address, email: value("email"), phone: value("phone") };
    setBusy(true); setError("");
    try {
      await api(item ? `/api/vault/${item.id}` : "/api/vault", { method: item ? "PUT" : "POST", body: JSON.stringify(payload), timeoutMs: 15_000 });
      form.current?.reset(); onSaved();
    } catch { setError(t("vault.saveError")); }
    finally { setBusy(false); }
  }
  const address = item?.address ?? item?.billing;
  return <Card title={item ? t("vault.edit") : t(`vault.add.${kind}`)}>
    <form ref={form} onSubmit={(event) => void submit(event)} className="flex flex-col gap-4" aria-busy={busy} aria-describedby={error ? "vault-form-error" : undefined} autoComplete="off">
      {error && <p id="vault-form-error" role="alert" className="text-sm text-danger">{error}</p>}
      <label className="text-sm text-ink-secondary">{t("vault.label")}<input name="label" required maxLength={200} defaultValue={item?.label} className={inputClass} /></label>
      {kind === "login" ? <>
        <label className="text-sm text-ink-secondary">{t("vault.website")}<input name="website" type="url" required maxLength={2048} defaultValue={item?.origins[0]} className={inputClass} /></label>
        <label className="text-sm text-ink-secondary">{t("vault.username")}<input name="username" required maxLength={320} defaultValue={item?.username} className={inputClass} /></label>
        <label className="text-sm text-ink-secondary">{t("vault.password")}<input name="password" type="password" required={!item} maxLength={4096} autoComplete="new-password" className={inputClass} aria-describedby="vault-hidden-help" /></label>
      </> : <>
        <label className="text-sm text-ink-secondary">{t(kind === "apiKey" ? "vault.apiOrigins" : "vault.origins")}<textarea name="origins" required={kind !== "apiKey"} defaultValue={item?.origins.join("\n")} className={inputClass} rows={2} /></label>
        {kind === "apiKey" ? <>
          {item && <div className="flex items-center gap-3">
            <p role="status" className="text-sm text-ink-secondary">{t("vault.secretStored")}</p>
            <button type="button" disabled={busy} onClick={() => setReplacingSecret(!replacingSecret)} className="rounded-lg bg-control px-3 py-2 text-sm text-ink">{t(replacingSecret ? "vault.cancelReplace" : "vault.replaceSecret")}</button>
          </div>}
          {(!item || replacingSecret) && <label className="text-sm text-ink-secondary">{t("vault.secret")}<input name="secret" type="password" required={!item} maxLength={8192} autoComplete="off" className={inputClass} aria-describedby="vault-hidden-help" /></label>}
          <VaultAuthFields item={item} inputClass={inputClass} />
        </> : <>
        {kind === "card" && <>
          <label className="text-sm text-ink-secondary">{t("vault.number")}<input name="number" type="password" inputMode="numeric" required={!item} maxLength={25} autoComplete="off" className={inputClass} aria-describedby="vault-hidden-help" /></label>
          <div className="grid grid-cols-2 gap-3">
            <label className="text-sm text-ink-secondary">{t("vault.expiryMonth")}<input name="expiryMonth" type="number" required min={1} max={12} defaultValue={item?.expiryMonth} className={inputClass} /></label>
            <label className="text-sm text-ink-secondary">{t("vault.expiryYear")}<input name="expiryYear" type="number" required min={2000} max={9999} defaultValue={item?.expiryYear} className={inputClass} /></label>
          </div>
        </>}
        <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-medium text-ink">{t("vault.address")}</legend>
          {addressFields.map((field) => <label key={field} className="text-sm text-ink-secondary">{t(`vault.address.${field}`)}<input name={field} maxLength={field === "postalCode" ? 40 : field === "country" ? 100 : field === "line1" || field === "line2" ? 300 : 200} defaultValue={address?.[field]} className={inputClass} /></label>)}
        </fieldset>
        {kind === "contact" && <>
          <label className="text-sm text-ink-secondary">{t("vault.email")}<input name="email" type="email" maxLength={320} defaultValue={item?.email} className={inputClass} /></label>
          <label className="text-sm text-ink-secondary">{t("vault.phone")}<input name="phone" type="tel" maxLength={80} defaultValue={item?.phone} className={inputClass} /></label>
        </>}
        </>}
      </>}
      {kind !== "contact" && <p id="vault-hidden-help" className="text-xs text-ink-secondary">{item ? t("vault.keepSecret") : t("vault.hiddenSecret")}</p>}
      <label className="text-sm text-ink-secondary">{t("vault.hints")}<textarea name="hints" maxLength={1000} defaultValue={item?.hints} className={inputClass} /></label>
      <fieldset className="flex flex-col gap-2 rounded-lg border border-hairline p-3">
        <legend className="px-1 text-sm font-medium text-ink">{t("vault.allowedBots")}</legend>
        <p className="text-xs text-ink-secondary">{t(kind === "apiKey" ? "vault.grantsHelp.apiKey" : kind === "login" ? "vault.grantsHelp.login" : "vault.grantsHelp")}</p>
        <label className="flex items-center gap-2 text-sm font-medium text-ink"><input type="checkbox" name="allBots" defaultChecked={item ? item.allBots : true} />{t("vault.allBots")}</label>
        <p className="text-xs text-ink-secondary">{t("vault.onlyTheseBots")}</p>
        {bots.map((bot) => <label key={bot.id} className="flex items-center gap-2 text-sm text-ink"><input type="checkbox" name="botIds" value={bot.id} defaultChecked={item?.botIds.includes(bot.id)} />{bot.name}</label>)}
      </fieldset>
      <label className="text-sm text-ink-secondary">{t("vault.expiresAt")}<input name="expiresAt" type="datetime-local" defaultValue={localDate(item?.expiresAt)} className={inputClass} /></label>
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className="rounded-lg bg-accent px-4 py-2 text-sm text-white disabled:opacity-50">{busy ? t("vault.saving") : t("vault.save")}</button>
        <button type="button" disabled={busy} onClick={onCancel} className="rounded-lg bg-control px-4 py-2 text-sm text-ink">{t("vault.cancel")}</button>
      </div>
    </form>
  </Card>;
}
