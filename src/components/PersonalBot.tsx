// The Private Bot on the desktop (shared/personal-bot.ts): its badge, the
// sidebar's "Create your Private Bot" entry, Settings > Private Bot, and
// the Company / Personal owner tag on every AI account card. Liquid Glass
// surfaces, plain language. Creation is desktop-only for now.
import { useState } from "react";
import { Lock, Sparkles } from "lucide-react";

import { api, useStore, type InstanceInfo } from "@/state/store";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { openBotAction } from "@/lib/open-bot";
import { offersPersonalBot, setEngineOwner, usePersonalBotView } from "@/lib/personal-bot";
import type { EngineOwner, PersonalBotView } from "../../shared/personal-bot";
import { BotAvatar } from "./Avatar";
import { Card, ManagedByOrganization, SettingRow, Switch } from "./SettingsPrimitives";
import { PersonalBadge } from "./PersonalBadge";

export { PersonalBadge };

const glass = "rounded-2xl border border-hairline/40 bg-card/80 backdrop-blur-xl backdrop-saturate-150";

/** Sidebar: "Create your Private Bot", while the person has none and the
 * organisation allows one. Opens the interview (BotInterview.tsx), which
 * asks a few questions and creates it: nothing to fill in by hand. */
export function SidebarPersonalBotEntry() {
  const { dispatch } = useStore();
  const { view } = usePersonalBotView();
  const remoteClient = typeof window !== "undefined" && window.ogb?.remoteClient?.active === true;
  if (!offersPersonalBot(view, remoteClient)) return null;
  return (
    <button
      type="button"
      data-create-personal-bot
      title={t("personalBot.createHint")}
      aria-describedby="create-private-bot-hint"
      onClick={() => dispatch({ type: "openBotInterview", launch: { mode: "personal" } })}
      className="flex min-h-10 w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-ink hover:bg-raised/50"
    >
      <Sparkles size={20} className="text-accent" aria-hidden />
      <span className="text-[14px]">{t("personalBot.create")}</span>
      <span id="create-private-bot-hint" className="sr-only">{t("personalBot.createHint")}</span>
    </button>
  );
}

/** The account line on Settings > Private Bot: every Personal account and
 * every subscription, whichever owner (the tag is a label, not a wall). */
export function privateBotAccountsLine(view: Pick<PersonalBotView, "personalAccounts" | "subscriptionAccounts" | "availableAccounts">): string {
  const total = view.availableAccounts ?? view.personalAccounts;
  if (total <= 0) return t("personalBot.accounts.none");
  return t("personalBot.accounts.count", {
    count: String(total), subscriptions: String(view.subscriptionAccounts ?? 0), personal: String(view.personalAccounts),
  });
}

/** Settings > Private Bot. */
export function PersonalBotSettings() {
  const { view, reload } = usePersonalBotView();
  const { state, dispatch } = useStore();
  const [savingLocal, setSavingLocal] = useState(false);
  const [error, setError] = useState("");
  if (!view) {
    return <Card title={t("personalBot.title")} subtitle={t("personalBot.subtitle")}><p className="text-[12px] text-ink-secondary">{t("personalBot.loading")}</p></Card>;
  }
  const bot = view.botId ? state.bots.find((candidate) => candidate.id === view.botId) : undefined;
  const toggleLocal = async () => {
    setSavingLocal(true);
    setError("");
    try {
      await api("/api/personal-bot/settings", { method: "PUT", body: JSON.stringify({ useLocalModels: !view.useLocalModels }) });
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSavingLocal(false);
    }
  };
  const toggleChibiLink = async () => {
    setSavingLocal(true);
    setError("");
    try {
      await api("/api/personal-bot/settings", { method: "PUT", body: JSON.stringify({ chibiLink: !view.chibiLink }) });
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSavingLocal(false);
    }
  };
  // The link is on only when the person and the organisation both allow it.
  const chibiLinkOn = view.chibiLink && view.chibiLinkAllowed;
  const toggleWorkMemory = async () => {
    setSavingLocal(true);
    setError("");
    try {
      await api("/api/personal-bot/settings", { method: "PUT", body: JSON.stringify({ readWorkMemory: !view.readWorkMemory }) });
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSavingLocal(false);
    }
  };
  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-[22px] font-semibold tracking-tight text-ink">{t("personalBot.title")}</h1>
        <p className="mt-2 max-w-lg text-[13px] leading-relaxed text-ink-secondary">{t("personalBot.subtitle")}</p>
      </div>
      {!view.allowed ? (
        <div className={cn(glass, "p-4")}>
          <div className="flex items-center gap-2 text-[14px] font-medium text-ink"><Lock size={14} aria-hidden />{t("personalBot.disabled")}</div>
          <p className="mt-1 text-[12.5px] leading-relaxed text-ink-secondary">{t("personalBot.disabledHint")}</p>
          <div className="mt-2"><ManagedByOrganization /></div>
        </div>
      ) : bot ? (
        <div className={cn(glass, "flex items-center gap-3 p-4")}>
          <BotAvatar bot={bot} size={44} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2"><span className="truncate text-[15px] font-medium text-ink">{bot.name}</span><PersonalBadge /></div>
            <p className="mt-0.5 text-[12.5px] text-ink-secondary">{t("personalBot.editHint")}</p>
          </div>
          <div className="flex shrink-0 flex-col gap-1.5 sm:flex-row">
            <button type="button" onClick={() => { dispatch({ type: "toggleAppSettings", open: false }); dispatch(openBotAction(bot)); }}
              className="rounded-lg bg-accent px-3 py-1.5 text-[13px] font-medium text-white">{t("personalBot.open")}</button>
            <button type="button" onClick={() => { dispatch({ type: "toggleAppSettings", open: false }); dispatch({ type: "select", id: bot.id });
              dispatch({ type: "toggleSettings", open: true, section: "identity" }); }}
              className="rounded-lg bg-control px-3 py-1.5 text-[13px] text-ink hover:bg-raised-hover">{t("personalBot.edit")}</button>
          </div>
        </div>
      ) : (
        <div className={cn(glass, "flex flex-col items-start gap-2 p-4")}>
          <div className="text-[15px] font-medium text-ink">{t("personalBot.create")}</div>
          <p className="text-[12.5px] leading-relaxed text-ink-secondary">{(view.availableAccounts ?? view.personalAccounts) === 0 ? t("personalBot.form.noAccounts") : t("personalBot.interviewHint")}</p>
          <button type="button" data-create-personal-bot-interview onClick={() => dispatch({ type: "openBotInterview", launch: { mode: "personal" } })}
            className="mt-1 flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-[13px] font-medium text-white">
            <Sparkles size={14} aria-hidden />{t("personalBot.startInterview")}
          </button>
        </div>
      )}
      {view.allowed && (
        <Card>
          <SettingRow title={t("personalBot.local.title")} subtitle={t("personalBot.local.subtitle")}>
            <Switch checked={view.useLocalModels} disabled={savingLocal} aria-label={t("personalBot.local.title")} onClick={() => void toggleLocal()} />
          </SettingRow>
          <SettingRow title={t("personalBot.workMemory.title")} subtitle={t("personalBot.workMemory.subtitle")}>
            <Switch checked={view.readWorkMemory} disabled={savingLocal} aria-label={t("personalBot.workMemory.title")} onClick={() => void toggleWorkMemory()} />
          </SettingRow>
          <SettingRow title={t("personalBot.chibiLink.title")} subtitle={t(view.chibiLinkAllowed ? "personalBot.chibiLink.subtitle" : "personalBot.chibiLink.managed")}>
            {view.chibiLinkAllowed ? (
              <Switch checked={view.chibiLink} disabled={savingLocal} aria-label={t("personalBot.chibiLink.title")} onClick={() => void toggleChibiLink()} />
            ) : (
              <span className="flex items-center gap-2" data-chibi-link-managed>
                <Switch checked={false} disabled aria-label={t("personalBot.chibiLink.title")} />
                <ManagedByOrganization />
              </span>
            )}
          </SettingRow>
          <SettingRow
            title={t("personalBot.accounts.title")}
            subtitle={privateBotAccountsLine(view)}
          >
            <button type="button" onClick={() => dispatch({ type: "toggleAppSettings", open: true, section: "engines" })}
              className="rounded-lg bg-control px-3 py-1.5 text-[13px] text-ink hover:bg-raised-hover">{t("personalBot.accounts.open")}</button>
          </SettingRow>
          {error && <p role="alert" className="mt-2 text-[12px] text-danger">{error}</p>}
        </Card>
      )}
      <div className={cn(glass, "p-4")}>
        <div className="text-[13px] font-medium text-ink">{t("personalBot.rules.title")}</div>
        <ul className="mt-2 flex list-disc flex-col gap-1 pl-5 text-[12.5px] leading-relaxed text-ink-secondary">
          <li>{t("personalBot.rules.private")}</li>
          <li>{t("personalBot.rules.workMemory")}</li>
          <li>{t("personalBot.rules.accounts")}</li>
          <li>{t("personalBot.rules.company")}</li>
          <li>{t("personalBot.rules.connections")}</li>
          <li>{t(chibiLinkOn ? "personalBot.rules.chibiLink" : "personalBot.rules.delegation")}</li>
          <li>{t("personalBot.rules.resting")}</li>
        </ul>
      </div>
    </div>
  );
}

/** "Company" or "Personal", on an AI account's card. The person changes it;
 * an account the organisation manages stays Company, locked. */
export function EngineOwnerTag({ instanceId, owner, locked, onChanged }: {
  instanceId: string;
  owner: EngineOwner | undefined;
  locked?: boolean;
  onChanged?: () => Promise<unknown> | void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!owner) return null;
  if (locked) {
    return (
      <span data-engine-owner="company" className="inline-flex items-center gap-1 rounded-full bg-control px-2 py-0.5 text-[11.5px] font-medium text-ink-secondary" title={t("owner.lockedHint")}>
        <Lock size={11} aria-hidden />{t("owner.company")}
      </span>
    );
  }
  const choose = async (next: EngineOwner) => {
    if (busy || next === owner) return;
    setBusy(true);
    setError("");
    try {
      await setEngineOwner(instanceId, next);
      await Promise.resolve(onChanged?.()).catch(() => {});
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <span role="radiogroup" aria-label={t("owner.label")} title={t("owner.hint")} data-engine-owner={owner}
        className="inline-flex rounded-full border border-hairline/40 bg-inset/70 p-0.5 backdrop-blur-xl">
        {(["company", "personal"] as const).map((value) => (
          <button key={value} type="button" role="radio" aria-checked={owner === value} disabled={busy} onClick={() => void choose(value)}
            className={cn("rounded-full px-2.5 py-0.5 text-[11.5px] font-medium transition-colors disabled:opacity-60",
              owner === value ? value === "personal" ? "bg-accent text-white" : "bg-raised text-ink" : "text-ink-secondary hover:text-ink")}>
            {t(value === "company" ? "owner.company" : "owner.personal")}
          </button>
        ))}
      </span>
      {error && <span role="alert" className="text-[11.5px] text-danger">{t("owner.failed", { error })}</span>}
    </span>
  );
}

/** The owner tag for an engine as /api/instances describes it. */
export function InstanceOwnerTag({ instance }: { instance: Pick<InstanceInfo, "instanceId" | "owner" | "ownerLocked"> }) {
  const { refreshInstances } = useStore();
  return <EngineOwnerTag instanceId={instance.instanceId} owner={instance.owner} locked={instance.ownerLocked} onChanged={refreshInstances} />;
}
