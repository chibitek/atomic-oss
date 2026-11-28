import { useState } from "react";
import { t } from "@/lib/i18n";
import { vaultAuthMode } from "../../shared/vault-api-providers";
import type { VaultMetadata } from "../../shared/vault";

export function VaultAuthFields({ item, inputClass }: { item?: VaultMetadata; inputClass: string }) {
  const [mode, setMode] = useState(vaultAuthMode(item ?? {}));
  return <>
    <label className="text-sm text-ink-secondary">{t("vault.authMode")}
      <select name="authMode" value={mode} onChange={(event) => setMode(event.target.value as "auto" | "custom")} className={inputClass}>
        <option value="auto">{t("vault.authAuto")}</option>
        <option value="custom">{t("vault.authCustom")}</option>
      </select>
    </label>
    <div className="grid grid-cols-2 gap-3">
      <label className="text-sm text-ink-secondary">{t("vault.header")}<input name="header" required readOnly={mode === "auto"} maxLength={64} pattern="[A-Za-z0-9-]+" defaultValue={item?.header ?? "Authorization"} className={inputClass} /></label>
      <label className="text-sm text-ink-secondary">{t("vault.prefix")}<input name="prefix" readOnly={mode === "auto"} maxLength={32} defaultValue={item?.prefix ?? "Bearer "} className={inputClass} aria-describedby="vault-prefix-help" /></label>
    </div>
    <p id="vault-prefix-help" className="text-xs text-ink-secondary">{t("vault.prefixHelp")}</p>
  </>;
}
