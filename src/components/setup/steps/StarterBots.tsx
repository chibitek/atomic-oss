import { t } from "@/lib/i18n";
import { useState } from "react";
import { botRole, type BotRole } from "@/lib/bot-roles";
import { LocalNewBotDialog } from "../../NewBotDialog";

/** Review the generic foundation in the existing creation dialog. No bot,
 * connection or permission is created merely by answering the interview. */
export function StarterBots({ roleIds }: { roleIds: string[] }) {
  const [reviewing, setReviewing] = useState<BotRole | null>(null);
  const [added, setAdded] = useState<string[]>([]);
  const roles = [...new Set(roleIds)].map(botRole).filter((role): role is BotRole => Boolean(role));
  return <section className="mb-5" aria-labelledby="starter-bots-title">
    <h3 id="starter-bots-title" className="text-[15px] font-semibold">{t("setup.starters.title")}</h3>
    <p className="mt-1 text-[13px] text-ink-secondary">{t("setup.starters.intro")}</p>
    <ul className="mt-3 space-y-2">
      {roles.map(role => <li key={role.id} className="rounded-xl border border-hairline/40 bg-card p-3">
        <div className="font-medium">{role.title}</div>
        <p className="mt-1 text-[13px] text-ink-secondary">{role.description}</p>
        <button type="button" disabled={added.includes(role.id)} onClick={() => setReviewing(role)}
          className="mt-2 min-h-11 rounded-lg bg-control px-3 text-[13px] hover:bg-raised-hover disabled:opacity-60">
          {added.includes(role.id) ? t("setup.starters.added") : t("setup.starters.review", { name: role.name })}
        </button>
      </li>)}
    </ul>
    {reviewing && <div data-foundation-dialog>
      <LocalNewBotDialog foundationRole={reviewing} preserveSelection
        onClose={() => setReviewing(null)} onCreated={() => setAdded(previous => [...previous, reviewing.id])} />
    </div>}
  </section>;
}
