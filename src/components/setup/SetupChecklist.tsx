// Settings → Setup: every setup step with done, skipped or not done yet, and
// Continue, which reopens the wizard on that step.
import { CheckCircle2, CircleDashed, MinusCircle } from "lucide-react";
import { t } from "@/lib/i18n";
import { checklist, readProgress, screensFor, type ChecklistItem } from "@/lib/setup-wizard";
import { useStore } from "@/state/store";
import { desktopPlatform, localDesktopPage } from "../onboarding/WelcomeGate";
import { stepLabel } from "./labels";
import { ManagedByOrganization, SettingRow } from "../SettingsPrimitives";
import { UNMANAGED_SETUP, useManagedSetup, type ManagedSetup } from "./managed";
import { secondaryButton } from "./parts";

/** The organisation's MDM setup keys, shown as decided by it. */
export function ManagedSetupRows({ managed }: { managed: ManagedSetup }) {
  if (!managed.googleSignIn && !managed.googleDomain) return null;
  return (
    <div className="overflow-hidden rounded-xl border border-hairline/40 bg-card">
      {managed.googleSignIn && (
        <SettingRow title={t("setup.managed.googleSignIn")} subtitle={t(managed.googleSignIn === "required" ? "setup.managed.required" : "setup.managed.suggested")}>
          <ManagedByOrganization />
        </SettingRow>
      )}
      {managed.googleDomain && (
        <SettingRow title={t("setup.managed.googleDomain")} subtitle={managed.googleDomain}>
          <ManagedByOrganization />
        </SettingRow>
      )}
    </div>
  );
}

export function SetupChecklistView({ items, onContinue, managed = UNMANAGED_SETUP }: { items: ChecklistItem[]; onContinue: (key: string) => void; managed?: ManagedSetup }) {
  const done = items.filter((item) => item.status === "done").length;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-[13px] leading-relaxed text-ink-secondary">{t("setup.checklist.intro")}</p>
      <ManagedSetupRows managed={managed} />
      <p className="text-[12.5px] text-ink-secondary" aria-live="polite">{t("setup.checklist.count", { done, total: items.length })}</p>
      <ul className="divide-y divide-hairline/40 overflow-hidden rounded-xl border border-hairline/40 bg-card">
        {items.map((item) => (
          <li key={item.key} className="flex items-center gap-3 px-3.5 py-2.5" data-status={item.status}>
            {item.status === "done" ? (
              <CheckCircle2 size={16} className="shrink-0 text-success" aria-hidden="true" />
            ) : item.status === "skipped" ? (
              <MinusCircle size={16} className="shrink-0 text-ink-secondary" aria-hidden="true" />
            ) : (
              <CircleDashed size={16} className="shrink-0 text-ink-secondary" aria-hidden="true" />
            )}
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13.5px] font-medium text-ink">{stepLabel(item.screen)}</div>
              <div className="text-[12px] text-ink-secondary">{t(`setup.checklist.status.${item.status}`)}</div>
            </div>
            {item.status !== "done" && (
              <button type="button" onClick={() => onContinue(item.key)} className={secondaryButton} aria-label={t("setup.checklist.continueAria", { step: stepLabel(item.screen) })}>
                {t("setup.checklist.continue")}
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function SetupChecklist() {
  const { state, dispatch } = useStore();
  const progress = readProgress(state.config?.onboarding);
  const managed = useManagedSetup() ?? UNMANAGED_SETUP;
  const items = checklist(screensFor({ picks: progress.picks ?? [], desktop: localDesktopPage(), platform: desktopPlatform(), google: managed.googleSignIn }), progress);
  return <SetupChecklistView items={items} managed={managed} onContinue={(key) => dispatch({ type: "toggleWelcome", open: true, step: key })} />;
}
