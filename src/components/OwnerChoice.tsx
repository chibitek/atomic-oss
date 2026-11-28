import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { EngineOwner } from "../../shared/personal-bot";

/** Company or Personal, asked for every new account. Company accounts serve
 * company bots; a Personal one only the Private Bot (shared/personal-bot.ts). */
export function OwnerChoice({ value, onChange, disabled }: { value: EngineOwner; onChange: (owner: EngineOwner) => void; disabled?: boolean }) {
  return (
    <fieldset className="flex flex-col gap-1.5" disabled={disabled}>
      <legend className="mb-1 text-[12px] text-ink-secondary">{t("owner.label")}</legend>
      <div role="radiogroup" aria-label={t("owner.label")} className="flex w-fit rounded-lg bg-inset p-0.5" data-owner-choice>
        {(["company", "personal"] as const).map((owner) => (
          <button key={owner} type="button" role="radio" aria-checked={value === owner} onClick={() => onChange(owner)} data-owner={owner}
            className={cn("rounded-md px-3 py-1 text-[12.5px]", value === owner ? "bg-raised font-medium text-ink shadow-sm" : "text-ink-secondary hover:text-ink")}>
            {t(owner === "company" ? "owner.company" : "owner.personal")}
          </button>
        ))}
      </div>
      <p className="text-[11.5px] leading-relaxed text-ink-secondary">{t(value === "personal" ? "owner.addToggleHint" : "owner.companyHint")}</p>
    </fieldset>
  );
}
