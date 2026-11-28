// "You have 3 Claude accounts. Name them so you can tell them apart."
// (shared/engine-choices.ts): shown in Classes & failover and in Settings >
// AI & accounts > Subscriptions, where each account has its Rename button.
import { t } from "@/lib/i18n";
import { accountsToNameFor } from "@/lib/engine-choices";
import type { InstanceInfo } from "@/state/store";

export function NameAccountsNotice({ instances, onOpen }: {
  instances: readonly InstanceInfo[];
  /** Open the Subscriptions tab, where Rename is. Absent on that tab itself. */
  onOpen?: () => void;
}) {
  const unnamed = accountsToNameFor(instances);
  if (!unnamed.length) return null;
  return (
    <div role="status" data-name-accounts className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-[12.5px] leading-relaxed text-ink">
      <span className="min-w-0 flex-1 basis-60">
        {unnamed.map(({ brand, count }) => t("engineChoices.nameAccounts", { count: String(count), name: brand })).join(" ")}
      </span>
      {onOpen && (
        <button type="button" onClick={onOpen} className="shrink-0 font-medium text-accent hover:underline">{t("engineChoices.nameAccountsOpen")}</button>
      )}
    </div>
  );
}
